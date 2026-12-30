import { useState } from 'react'
import { Check, ScrollText } from 'lucide-react'
import { api } from '../lib/api'
import type { ChatContextProposal } from '../lib/types'
import { attempt } from '../studio/store'
import { openContextDialog, setProjectContext, whenLine } from '../studio/context'

/** A context module the agent proposes: what it is and when it applies, the start of its guide and how many
 *  reference pictures it takes, with Create, Edit first (the Project context dialog, opened on it) and Discard; once
 *  settled, a line says what became of it. */
export function ProposalCard({ chat, at, c }: { chat: string; at: number; c: ChatContextProposal }) {
  const [busy, setBusy] = useState(false)
  const settle = async (action: 'create' | 'discard') => {
    setBusy(true)
    const r = await attempt(() => api.settleProposal(chat, at, action))
    setBusy(false)
    if (r) setProjectContext(r.context)
  }
  return (
    <div className="pointer-events-auto flex w-full flex-col gap-2 rounded-pop border border-line bg-raised p-3">
      <div className="flex items-center gap-2">
        <ScrollText className="size-3.5 shrink-0 text-ai-fg" />
        <span className="min-w-0 flex-1 truncate text-body font-medium text-fg">
          {c.module ? 'Change the context module' : 'New context module'}: {c.name}
        </span>
        <span className="shrink-0 text-caption text-fg-faint">{whenLine(c)}</span>
      </div>
      <div className="line-clamp-4 whitespace-pre-wrap text-callout text-fg-muted">{c.body}</div>
      {c.cards.length > 0 && <div className="text-caption text-fg-faint">With {c.cards.length} reference picture{c.cards.length === 1 ? '' : 's'} from the attached cards</div>}
      {c.status ? (
        <div className="flex items-center gap-1 text-caption text-fg-faint">
          {c.status === 'done' ? <><Check className="size-3 text-success" /> {c.module ? 'Changed' : 'Created'}{c.made ? ` (${c.made}.md)` : ''}</> : 'Discarded'}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <button className="btn-primary btn-sm" disabled={busy} onClick={() => void settle('create')}>
            {c.module ? 'Apply' : 'Create'}
          </button>
          <button className="btn btn-sm" disabled={busy} onClick={() => openContextDialog({ chat, at, proposal: c })}>
            Edit first
          </button>
          <button className="btn-ghost btn-sm ml-auto" disabled={busy} onClick={() => void settle('discard')}>
            Discard
          </button>
        </div>
      )}
    </div>
  )
}

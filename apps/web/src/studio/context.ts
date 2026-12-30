import { create } from 'zustand'
import { CONTEXT_KINDS, type ChatContextProposal, type ContextModule, type ProjectContext } from '../lib/types'
import { api } from '../lib/api'

/** The open project's context (server context.ts), for the prompt bar's picker and the frame menu; the Project context
 *  dialog keeps it current. */
export const useProjectContext = create<{ ctx: ProjectContext | null }>(() => ({ ctx: null }))

export function loadContext() {
  useProjectContext.setState({ ctx: null })
  api.context().then((ctx) => useProjectContext.setState({ ctx }), () => {})
}

export const setProjectContext = (ctx: ProjectContext) => useProjectContext.setState({ ctx })

/** The Project context dialog: open, and the chat proposal it opens with (Edit first on a module an agent proposed). */
export interface ProposalRef {
  chat: string
  at: number
  proposal: ChatContextProposal
}
export const useContextDialog = create<{ open: boolean; proposal: ProposalRef | null }>(() => ({ open: false, proposal: null }))
export const openContextDialog = (proposal: ProposalRef | null = null) => useContextDialog.setState({ open: true, proposal })
export const closeContextDialog = () => useContextDialog.setState({ open: false, proposal: null })

/** The modules in use (a linked one a project module hides is left out). */
export const liveModules = (ctx: ProjectContext | null): ContextModule[] => (ctx?.modules ?? []).filter((m) => !m.hidden)

/** Tie a module to a frame or untie it: the frame's pictures use it. */
export async function toggleFrameModule(frame: string, id: string) {
  const ctx = useProjectContext.getState().ctx
  if (!ctx) return
  const cur = ctx.frames[frame] ?? []
  const frames = { ...ctx.frames, [frame]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] }
  setProjectContext(await api.setContext({ frames }))
}

/** When a module applies, in a few words (the list's second line). */
export function whenLine(m: Pick<ContextModule, 'use' | 'kinds' | 'when'>) {
  if (m.use === 'always') return 'Always'
  if (m.use === 'manual') return 'When picked'
  const kinds = m.kinds.map((k) => CONTEXT_KINDS.find((x) => x.value === k)?.label ?? k)
  return kinds.length ? kinds.join(', ') : m.when ? 'When the AI finds it fits' : 'Auto'
}

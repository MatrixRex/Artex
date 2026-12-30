/** The AI connections as the web app knows them, and whether the AI providers dialog is open. */
import { create } from 'zustand'
import { api } from '../lib/api'
import { DEFAULT_MODEL, modelRef, parseModelRef, ROLE_KIND, LINK_BUSY, SIGN_IN_BUSY, type AiState, type LinkFlow, type Caps, type ModelKind, type ModelRef, type Role, type SignInFlow } from '../lib/types'

/** `flow`: the one-click set-up going on, or just ended; `link`: the same for adding from a link. */
export const useAi = create<{ state: AiState | null; open: boolean; flow: SignInFlow | null; link: LinkFlow | null }>(() => ({ state: null, open: false, flow: null, link: null }))

let linkPoll = 0
export function setLink(link: LinkFlow | null) {
  const before = useAi.getState().link
  useAi.setState({ link })
  window.clearTimeout(linkPoll)
  const running = Object.values(link?.runs ?? {}).some((x) => x.state === 'running')
  if (link && (LINK_BUSY.includes(link.step) || running)) linkPoll = window.setTimeout(askLink, 1000)
  if (link && (link.step !== before?.step || link.id !== before?.id)) void loadAi(false)
}

async function askLink() {
  try {
    setLink((await api.linkFlow()).flow)
  } catch {
    linkPoll = window.setTimeout(askLink, 3000)
  }
}

let poll = 0
/** Keep the set-up's state, and ask for it while it works (also with the dialog closed). */
export function setFlow(flow: SignInFlow | null) {
  const before = useAi.getState().flow
  useAi.setState({ flow })
  window.clearTimeout(poll)
  if (flow && SIGN_IN_BUSY.includes(flow.step)) poll = window.setTimeout(askFlow, 1000)
  // Connections and jobs change while it runs and when it ends.
  if (flow && (flow.step !== before?.step || flow.id !== before?.id)) void loadAi(false)
}

async function askFlow() {
  try {
    setFlow((await api.signInFlow()).flow)
  } catch {
    poll = window.setTimeout(askFlow, 3000)
  }
}

export const setAi = (state: AiState) => useAi.setState({ state })
export const openAiProviders = () => useAi.setState({ open: true })

/** `withFlow`: also pick up a set-up already going on (after a reload). */
export async function loadAi(withFlow = true) {
  try {
    if (withFlow) {
      setFlow((await api.signInFlow()).flow)
      setLink((await api.linkFlow()).flow)
    }
    setAi(await api.ai())
  } catch {
    /* asked again when the dialog opens */
  }
}

/** The models of one kind that can be used now (their connection is on and passed its test for that kind). */
export function modelChoices(state: AiState | null, kind: ModelKind): { ref: ModelRef; label: string }[] {
  const usable = (state?.entries ?? []).filter((e) => e.enabled && e.test?.ok && (!e.test.kinds || e.test.kinds.includes(kind)))
  // A CLI's own default model goes by the connection's name.
  return usable.flatMap((e) => e.models.filter((m) => m.kind === kind).map((m) => ({ ref: modelRef(e.id, m.id), label: m.id === DEFAULT_MODEL ? e.name : usable.length > 1 ? `${m.id} · ${e.name}` : m.id })))
}

/** Who would do a job now (with a model picked for this run, when it can): whether anyone can, and what they can do.
 *  Ready while the state is not loaded yet: the server says so itself. */
export function useJob(role: Role, picked?: string): { ready: boolean; caps?: Caps } {
  const state = useAi((s) => s.state)
  if (!state) return { ready: true }
  const kind = ROLE_KIND[role]
  const chosen = picked && modelChoices(state, kind).some((c) => c.ref === picked) ? picked : state.status[role].ref
  const entry = state.entries.find((e) => e.id === parseModelRef(chosen)?.entry)
  return { ready: !!chosen, caps: entry?.test?.caps }
}

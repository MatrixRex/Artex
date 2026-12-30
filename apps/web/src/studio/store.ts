import { create } from 'zustand'
import type { BoardView } from './boardView'
import { api, type BatchRun } from '../lib/api'
import type { Board, BoardStack, CardKind, Jobs, RecipeRunView } from '../lib/types'

export interface Filters {
  kind: 'all' | CardKind
  status: 'all' | 'busy' | 'error' | 'final'
}

interface StudioState {
  board: Board | null
  stacks: Record<string, BoardStack>
  jobs: Jobs | null
  runs: RecipeRunView[]
  /** Work queued on its own; with `runs`, the Runs list. */
  batches: BatchRun[]
  /** Cards copied with Ctrl+C on the canvas: Ctrl+V in a prompt pastes them as image references. */
  copied: { ids: string[]; at: number } | null
  connected: boolean
  error: string
  /** Selected stack ids (mirrors the canvas selection). */
  selected: string[]
  search: string
  filters: Filters
  /** The mounted canvas, whichever library draws it. */
  view: BoardView | null
  /** Bumped when marks change on the canvas (for components that show them). */
  marksRev: number
  setError: (e: string) => void
}

export const useStudio = create<StudioState>((set) => ({
  board: null,
  stacks: {},
  jobs: null,
  runs: [],
  batches: [],
  copied: null,
  connected: false,
  error: '',
  selected: [],
  search: '',
  filters: { kind: 'all', status: 'all' },
  view: null,
  marksRev: 0,
  setError: (error) => set({ error }),
}))

/** Which side panels show (the Layers sidebar and the Inspector), remembered in this browser. On a first visit the
 *  sidebar starts hidden in a window under 1200 px wide, so the canvas keeps room. */
const PANELS_KEY = 'artex.panels'
function loadPanels(): { left: boolean; right: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(PANELS_KEY) ?? 'null')
    if (v && typeof v.left === 'boolean' && typeof v.right === 'boolean') return v
  } catch {
    /* storage unavailable */
  }
  return { left: typeof innerWidth !== 'number' || innerWidth >= 1200, right: true }
}
export const usePanels = create<{ left: boolean; right: boolean }>(() => loadPanels())
export function togglePanel(side: 'left' | 'right') {
  usePanels.setState((s) => ({ [side]: !s[side] }))
  try {
    localStorage.setItem(PANELS_KEY, JSON.stringify(usePanels.getState()))
  } catch {
    /* kept for this session only */
  }
}

export const studio = {
  get: useStudio.getState,
  set: useStudio.setState,
}

// One board fetch at a time; a revision that arrives mid-fetch triggers one more.
let loading = false
let again = false
export async function loadBoard() {
  if (loading) {
    again = true
    return
  }
  loading = true
  try {
    do {
      again = false
      const board = await api.board()
      studio.set({ board, stacks: Object.fromEntries(board.stacks.map((s) => [s.id, s])), error: '' })
    } while (again)
  } catch (e) {
    studio.set({ error: (e as Error).message })
  } finally {
    loading = false
  }
}

export async function loadRuns() {
  try {
    const [r, b] = await Promise.all([api.runs(), api.batches()])
    studio.set({ runs: r.runs, batches: b.batches })
  } catch {
    /* banner shows connection problems */
  }
}

/** Run an action, surfacing its error in the banner. */
/** Run a server call; a failure shows as an error, a success (when `done` is given) as a short confirmation. */
export async function attempt<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const r = await fn()
    if (done) notify(done)
    return r
  } catch (e) {
    studio.set({ error: (e as Error).message })
    return undefined
  }
}

/** Short confirmations ("Queued 4 variations"), shown for a few seconds in the corner. */
export const useToasts = create<{ list: { id: number; text: string }[] }>(() => ({ list: [] }))
let toastId = 0
export function notify(text: string) {
  const id = ++toastId
  useToasts.setState((s) => ({ list: [...s.list.slice(-3), { id, text }] }))
  setTimeout(() => useToasts.setState((s) => ({ list: s.list.filter((t) => t.id !== id) })), 3500)
}

/** Text a stack matches in search: label, description, the prompt that made it, tags. */
export function searchText(s: BoardStack) {
  return [s.label, s.id, s.description, s.image?.prompt ?? '', s.tags.join(' ')].join(' ').toLowerCase()
}

export function matches(s: BoardStack, search: string, f: Filters) {
  if (f.kind !== 'all' && s.kind !== f.kind) return false
  if (f.status === 'busy' && !s.busy) return false
  if (f.status === 'error' && !s.error) return false
  if (f.status === 'final' && !s.final) return false
  const q = search.trim().toLowerCase()
  return !q || q.split(/\s+/).every((w) => searchText(s).includes(w))
}

// Debug handle (inspect the store from the console). Local app: always on.
;(window as unknown as { studio: typeof studio }).studio = studio

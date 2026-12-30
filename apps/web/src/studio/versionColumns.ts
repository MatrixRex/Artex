/** Expanded versions (the label row's ⇣ button): a card with it on shows every version in a column under it, newest first,
 *  and the card itself stays the current one. Off (the default) is the board as it was: one picture per card. Which cards
 *  are expanded is a view setting, kept per project in this browser (it is not part of the board). */
import { create } from 'zustand'
import { api, currentProjectId } from '../lib/api'
import type { HistoryImage } from '../lib/types'

const key = (project: string) => `studio.versionColumns.${project}`

function load(project: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(project)) ?? '[]')
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}

interface ColumnState {
  /** Expanded cards by project (read when the project is first asked for). */
  open: Record<string, string[]>
  /** Each expanded card's versions as last fetched, and what they were fetched for (its version count and current one). */
  images: Record<string, { for: string; list: HistoryImage[] }>
}

export const useColumns = create<ColumnState>(() => ({ open: {}, images: {} }))

/** The stored list for a project, read once (the same array each time, so a selector on it does not re-render). */
const stored = new Map<string, string[]>()
const storedFor = (project: string) => {
  let v = stored.get(project)
  if (!v) stored.set(project, (v = load(project)))
  return v
}

/** The cards expanded in the open project. */
export function useExpanded(): string[] {
  const project = currentProjectId()
  return useColumns((s) => s.open[project] ?? storedFor(project))
}

function save(project: string, ids: string[]) {
  useColumns.setState((s) => ({ open: { ...s.open, [project]: ids } }))
  try {
    localStorage.setItem(key(project), JSON.stringify(ids))
  } catch {
    /* storage unavailable */
  }
}

/** Expand or collapse the versions of these cards (`on` unset: flip them all by the first one). */
export function setExpanded(ids: string[], on?: boolean) {
  const project = currentProjectId()
  const now = useColumns.getState().open[project] ?? storedFor(project)
  const want = on ?? !now.includes(ids[0])
  save(project, want ? [...new Set([...now, ...ids])] : now.filter((id) => !ids.includes(id)))
}

/** Fetch a card's versions when `token` (its version count and current version) differs from the last fetch. */
export function loadVersions(card: string, token: string) {
  if (useColumns.getState().images[card]?.for === token) return
  // Mark it now so a render in between does not ask again; a failed fetch is tried at the next change.
  useColumns.setState((s) => ({ images: { ...s.images, [card]: { for: token, list: s.images[card]?.list ?? [] } } }))
  api.history(card).then(
    (r) => useColumns.setState((s) => ({ images: { ...s.images, [card]: { for: token, list: r.images } } })),
    () => useColumns.setState((s) => ({ images: { ...s.images, [card]: { for: '', list: s.images[card]?.list ?? [] } } })),
  )
}

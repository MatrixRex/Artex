import { useEffect, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { Home, X } from 'lucide-react'
import clsx from 'clsx'
import { api, openProject } from '../lib/api'
import { InlineName } from './common'

/** Open projects as tabs (like Figma's files), kept across restarts. */
interface Tab {
  id: string
  name: string
}

const KEY = 'artex.tabs'

function load(): Tab[] {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(t) ? t.filter((x) => x && typeof x.id === 'string') : []
  } catch {
    return []
  }
}

const useTabs = create<{ tabs: Tab[] }>(() => ({ tabs: load() }))

function setTabs(tabs: Tab[]) {
  useTabs.setState({ tabs })
  try {
    localStorage.setItem(KEY, JSON.stringify(tabs))
  } catch {
    /* storage unavailable */
  }
}

/** The open project gets a tab (at the end) if it has none. */
export function ensureTab(id: string) {
  const { tabs } = useTabs.getState()
  if (id && !tabs.some((t) => t.id === id)) setTabs([...tabs, { id, name: '' }])
}

export function nameTab(id: string, name: string) {
  const { tabs } = useTabs.getState()
  if (tabs.some((t) => t.id === id && t.name !== name)) setTabs(tabs.map((t) => (t.id === id ? { ...t, name } : t)))
}

/** A deleted project: drop its tab. */
export function dropTab(id: string) {
  const { tabs } = useTabs.getState()
  if (tabs.some((t) => t.id === id)) setTabs(tabs.filter((t) => t.id !== id))
}

/** Close a tab; closing the open one moves to its neighbour, or home when it was the last. */
function closeTab(id: string, active: string) {
  const { tabs } = useTabs.getState()
  const i = tabs.findIndex((t) => t.id === id)
  const rest = tabs.filter((t) => t.id !== id)
  setTabs(rest)
  if (id === active) openProject(rest[Math.min(i, rest.length - 1)]?.id ?? '')
}

/** The one bar at the top (40 px): home, the open projects as tabs, and what the open project puts left and right of
 *  them (panel toggles, jobs, help, settings). Double-click the open tab to rename its project. */
export function TabBar({ active, left, right, onRename }: { active: string; left?: ReactNode; right?: ReactNode; onRename?: (name: string) => void }) {
  const tabs = useTabs((s) => s.tabs)
  const [renaming, setRenaming] = useState(false)

  // Fill in names and drop tabs of projects that no longer exist.
  useEffect(() => {
    api.projects().then(
      ({ projects }) => {
        const names = new Map(projects.map((p) => [p.id, p.name]))
        const { tabs } = useTabs.getState()
        const next = tabs.filter((t) => names.has(t.id)).map((t) => ({ ...t, name: names.get(t.id)! }))
        if (next.length !== tabs.length || next.some((t, i) => t.name !== tabs[i].name)) setTabs(next)
      },
      () => {},
    )
  }, [])

  return (
    <nav className="flex h-10 shrink-0 items-stretch border-b border-line bg-canvas text-callout">
      <button
        className={clsx('grid w-10 shrink-0 place-items-center transition', !active ? 'text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg active:bg-press')}
        onClick={() => openProject('')}
        title="Home: all projects"
        aria-label="Home: all projects"
      >
        <Home className="size-4" />
      </button>
      {left && <div className="flex shrink-0 items-center gap-0.5 pr-1">{left}</div>}
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-1 [scrollbar-width:none]">
        {tabs.map((t) => (
          <div
            key={t.id}
            role="tab"
            aria-selected={t.id === active}
            title={t.id === active && onRename ? `${t.name || t.id} (double-click to rename)` : t.name || t.id}
            onClick={() => t.id !== active && openProject(t.id)}
            onDoubleClick={() => t.id === active && onRename && setRenaming(true)}
            onAuxClick={(e) => e.button === 1 && closeTab(t.id, active)}
            className={clsx(
              'group relative flex h-7 w-44 min-w-24 shrink cursor-default items-center gap-1 rounded-btn pl-3 pr-1 transition',
              t.id === active ? 'bg-control text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
            )}
          >
            {t.id === active && renaming && onRename ? (
              <InlineName value={t.name || t.id} editing onEditingChange={setRenaming} onRename={onRename} className="min-w-0 flex-1" />
            ) : (
              <span className="flex-1 truncate">{t.name || t.id}</span>
            )}
            <button
              className={clsx('grid size-5 shrink-0 place-items-center rounded-inner text-fg-faint transition hover:bg-hover hover:text-fg active:bg-press', t.id === active ? 'visible' : 'invisible group-hover:visible')}
              onClick={(e) => {
                e.stopPropagation()
                closeTab(t.id, active)
              }}
              title="Close tab"
              aria-label="Close tab"
            >
              <X className="size-3" />
            </button>
          </div>
        ))}
      </div>
      {right && <div className="flex shrink-0 items-center gap-0.5 px-2">{right}</div>}
    </nav>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, FolderSearch, FolderX, ImageOff, ImageUp, LayoutGrid, ListX, MoreHorizontal, Pencil, Plus, Search, Settings as SettingsIcon, Trash2, X } from 'lucide-react'
import { InlineName } from './common'
import clsx from 'clsx'
import { api, openProject } from '../lib/api'
import type { GlobalSettings, ProjectSummary } from '../lib/types'
import { SettingsDialog } from './SettingsDialog'
import { fileToDataUrl } from '../lib/image'
import { dropTab, nameTab } from './TabBar'
import { useModal } from './useModal'
import { IconButton } from './ui'

function ago(ms: number) {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return 'just now'
  const units: [number, string][] = [
    [60, 'minute'],
    [3600, 'hour'],
    [86400, 'day'],
    [604800, 'week'],
    [2629800, 'month'],
    [31557600, 'year'],
  ]
  let [n, unit] = units[0]
  for (const [secs, name] of units) if (s >= secs) [n, unit] = [secs, name]
  const v = Math.floor(s / n)
  return `${v} ${unit}${v > 1 ? 's' : ''} ago`
}

/** Home: every project as a card with a picture of its canvas (like Figma's file browser). */
export function ProjectPicker() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState(false)
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dropping, setDropping] = useState(false)
  const [version, setVersion] = useState('')
  useEffect(() => {
    api.health().then((h) => setVersion(h.version), () => {})
  }, [])

  // Settings shared by all projects: read when the dialog opens.
  const [settings, setSettings] = useState<GlobalSettings | null>(null)
  const openSettings = () => api.globalSettings().then(setSettings, (e) => setError(e.message))
  const changeSettings = (s: Partial<GlobalSettings>) => {
    setSettings((cur) => cur && { ...cur, ...s })
    api.setGlobalSettings(s).then(
      (saved) => setSettings((cur) => cur && saved),
      (e) => (setSettings(null), setError((e as Error).message)),
    )
  }

  /** Open a picked or dropped project, saying so when it came in as a copy. */
  const opened = (r: { id: string; copy: boolean; unpacked?: string }) => {
    if (r.copy) setNotice('That project is already in the list, so it was opened as a separate copy.')
    openProject(r.id)
  }

  const load = () =>
    api.projects().then(
      (r) => setProjects(r.projects),
      (e) => setError(e.message),
    )
  useEffect(() => {
    load()
  }, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (projects ?? []).filter((p) => !q || p.name.toLowerCase().includes(q)).sort((a, b) => (b.edited ?? 0) - (a.edited ?? 0))
  }, [projects, query])

  return (
    <div
      className={clsx('relative flex h-full flex-col bg-canvas text-fg', dropping && 'outline-2 -outline-offset-4 outline-sel')}
      onDragOver={(e) => {
        if (![...e.dataTransfer.items].some((i) => i.kind === 'file')) return
        e.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
      onDrop={async (e) => {
        e.preventDefault()
        setDropping(false)
        const file = [...e.dataTransfer.files].find((f) => f.name.toLowerCase().endsWith('.artex'))
        if (!file) return setError('Drop an .artex file to open it')
        setError('')
        setNotice(`Opening ${file.name}…`)
        try {
          const r = await api.openUpload(file)
          setNotice('')
          opened(r)
        } catch (err) {
          setNotice('')
          setError((err as Error).message)
        }
      }}
    >
      <header className="flex items-center gap-3 border-b border-line px-6 py-3">
        <div className="grid size-7 place-items-center rounded-btn bg-warn text-body font-bold text-ink">A</div>
        <h1 className="text-title2 font-semibold text-fg">Projects</h1>
        {version && <span className="text-callout text-fg-faint" title="Artex version">v{version}</span>}
        <div className="relative ml-4 w-72">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-fg-faint" />
          <input className="field pl-8" placeholder="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="ml-auto flex gap-2">
          <button
            className="btn"
            title="Open an .artex file, or the project.artex in a project folder (you can also drop an .artex file here)"
            onClick={async () => {
              setError('')
              try {
                const file = await api.dialog({ kind: 'open', title: 'Open an Artex project', filter: 'Artex project (*.artex)|*.artex' })
                if (!file) return
                if (!/[\\/]project\.artex$/i.test(file)) setNotice('Unpacking…')
                const r = await api.openPath(file)
                setNotice('')
                opened(r)
              } catch (e) {
                setNotice('')
                setError((e as Error).message)
              }
            }}
          >
            <FolderOpen className="size-3.5" /> Open…
          </button>
          <button className="btn-primary" onClick={() => setDialog(true)}>
            <Plus className="size-3.5" /> New project
          </button>
          <IconButton icon={SettingsIcon} label="Settings" onClick={openSettings} />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {error && (
          <div className="mb-4 flex items-center gap-3 text-body text-danger">
            {/failed to fetch|networkerror|load failed/i.test(error) ? "Can't reach the Artex server. Is it running?" : error}
            <button className="btn btn-sm" onClick={() => (setError(''), load())}>
              Retry
            </button>
          </div>
        )}
        {notice && (
          <div className="mb-4 flex items-center gap-3 text-body text-fg-muted">
            {notice}
            <IconButton size="sm" icon={X} label="Dismiss" onClick={() => setNotice('')} />
          </div>
        )}
        {!projects && !error && <div className="text-body text-fg-faint">Loading…</div>}
        {projects && !projects.length && (
          <div className="mt-24 flex flex-col items-center gap-3 text-center text-body text-fg-faint">
            No projects yet.
            <button className="btn-primary" onClick={() => setDialog(true)}>
              <Plus className="size-3.5" /> New project
            </button>
          </div>
        )}
        {projects && projects.length > 0 && !shown.length && <div className="text-body text-fg-faint">No project matches “{query}”.</div>}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-5">
          {shown.map((p) => (
            <ProjectCard key={p.id} p={p} onDelete={() => setDeleting(p)} onChanged={load} onError={setError} />
          ))}
        </div>
      </div>

      {settings && <SettingsDialog settings={settings} onChange={changeSettings} onClose={() => setSettings(null)} />}
      {dialog && <ProjectDialog projects={projects ?? []} onClose={() => setDialog(false)} />}
      {deleting && (
        <DeleteDialog
          p={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null)
            load()
          }}
        />
      )}
    </div>
  )
}

function ProjectCard({ p, onDelete, onChanged, onError }: { p: ProjectSummary; onDelete: () => void; onChanged: () => void; onError: (e: string) => void }) {
  // The project image fills the card; without one, the canvas preview.
  const src = p.cover ? `/api/p/${encodeURIComponent(p.id)}/cover?v=${p.cover}` : `/api/p/${encodeURIComponent(p.id)}/preview?v=${p.rev}`
  const [broken, setBroken] = useState('')
  const [menu, setMenu] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const setCover = async (s: Parameters<typeof api.setCover>[1]) => {
    try {
      await api.setCover(p.id, s)
      onChanged()
    } catch (e) {
      onError((e as Error).message)
    }
  }
  const item = 'menu-item'
  const run = async (fn: () => Promise<unknown>) => {
    setMenu(false)
    try {
      await fn()
      onChanged()
    } catch (e) {
      onError((e as Error).message)
    }
  }
  const locate = () =>
    run(async () => {
      const folder = await api.dialog({ kind: 'folder', title: `Where is “${p.name}” now?` })
      if (folder) await api.locateProject(p.id, folder)
    })
  const forget = () => run(() => api.forgetProject(p.id).then(() => dropTab(p.id)))
  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false)
    addEventListener('pointerdown', close)
    return () => removeEventListener('pointerdown', close)
  }, [menu])
  return (
    <div
      className="group relative"
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu(true)
      }}
    >
      <div ref={menuRef} className="absolute right-2 top-2 z-10">
        <button
          className={clsx(
            'grid size-7 place-items-center rounded-btn bg-raised/90 text-fg-2 shadow-pop backdrop-blur-xl transition hover:bg-control-hover hover:text-fg active:bg-control-on',
            menu ? 'visible' : 'invisible group-hover:visible',
          )}
          onClick={() => setMenu((v) => !v)}
          title="More"
        >
          <MoreHorizontal className="size-4" />
        </button>
        {menu && p.missing && (
          <div className="menu absolute right-0 top-full mt-1 w-52">
            <button className={item} onClick={locate}>
              <FolderSearch className="size-3.5" /> Locate…
            </button>
            <button className={item} onClick={forget}>
              <ListX className="size-3.5" /> Remove from list
            </button>
          </div>
        )}
        {menu && !p.missing && (
          <div className="menu absolute right-0 top-full mt-1 w-52">
            <button
              className={item}
              onClick={() => {
                setMenu(false)
                setRenaming(true)
              }}
            >
              <Pencil className="size-3.5" /> Rename
            </button>
            <button
              className={item}
              onClick={() => {
                setMenu(false)
                fileInput.current?.click()
              }}
            >
              <ImageUp className="size-3.5" /> Set project image…
            </button>
            <button className={item} onClick={() => run(() => api.revealProject(p.id))}>
              <FolderOpen className="size-3.5" /> Show in Explorer
            </button>
            {p.cover > 0 && (
              <button
                className={item}
                onClick={() => {
                  setMenu(false)
                  setCover({ clear: true })
                }}
              >
                <LayoutGrid className="size-3.5" /> Use canvas preview
              </button>
            )}
            <div className="menu-sep" />
            {!p.inLibrary && (
              <button className={item} onClick={forget} title="Take it off this list; the folder stays where it is">
                <ListX className="size-3.5" /> Remove from list
              </button>
            )}
            <button
              className="menu-item text-danger hover:bg-danger"
              onClick={() => {
                setMenu(false)
                onDelete()
              }}
            >
              <Trash2 className="size-3.5" /> Delete project…
            </button>
          </div>
        )}
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) setCover({ data: await fileToDataUrl(f) })
          }}
        />
      </div>
      <button
        className="flex w-full flex-col text-left"
        onClick={() => (p.missing ? locate() : openProject(p.id))}
        title={p.missing ? `Not found at ${p.folder}. Click to locate it` : `Open ${p.name}\n${p.folder}`}
      >
        <div className="relative aspect-[16/10] w-full overflow-hidden rounded-pop border border-line bg-panel transition group-hover:border-line-strong group-focus-visible:border-sel">
          {p.missing ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-callout text-fg-faint">
              <FolderX className="size-6" />
              Folder not found
              <span className="btn btn-sm">Locate…</span>
            </div>
          ) : broken === src ? (
            <div className="grid h-full place-items-center text-fg-ghost">
              <ImageOff className="size-6" />
            </div>
          ) : (
            <img
              src={src}
              className="h-full w-full object-cover"
              loading="lazy"
              draggable={false}
              onError={() => setBroken(src)}
            />
          )}
        </div>
      </button>
      <div className="mt-2 px-0.5">
        <div className="flex text-body font-medium text-fg" onDoubleClick={() => setRenaming(true)} title="Double-click to rename">
          <InlineName
            value={p.name}
            editing={renaming}
            onEditingChange={setRenaming}
            className="w-full"
            onRename={async (name) => {
              try {
                await api.renameProject(p.id, name)
                nameTab(p.id, name)
                onChanged()
              } catch (e) {
                onError((e as Error).message)
              }
            }}
          />
        </div>
        <div className="truncate text-callout text-fg-faint" title={p.folder}>
          {p.missing ? (
            p.folder
          ) : (
            <>
              Edited {ago(p.edited || p.created)} · {p.assets} card{p.assets === 1 ? '' : 's'}
              {!p.inLibrary && ` · ${p.folder.split(/[\\/]/).slice(-2, -1)[0] ?? ''}`}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** Confirm, then delete the project with all its data. */
function DeleteDialog({ p, onClose, onDeleted }: { p: ProjectSummary; onClose: () => void; onDeleted: () => void }) {
  const modal = useModal(() => !busy && onClose())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [busy, onClose])

  async function remove() {
    setBusy(true)
    setError('')
    try {
      await api.deleteProject(p.id)
      dropTab(p.id)
      // What this window kept about it: canvas view, prompt drafts.
      try {
        for (const k of Object.keys(localStorage)) if (k.startsWith('studio.') && k.endsWith(`.${p.id}`)) localStorage.removeItem(k)
      } catch {
        /* storage unavailable */
      }
      onDeleted()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={() => !busy && onClose()}>
      <div className="material-sheet w-[440px] max-w-full p-4" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-2 text-title3 font-semibold text-fg">Delete “{p.name}”?</h2>
        <p className="text-body text-fg-muted">
          This deletes its {p.assets} card{p.assets === 1 ? '' : 's'}, every image and version, and its job history from this computer
          {p.inLibrary ? '' : <>, with its folder <span className="break-all text-fg-2">{p.folder}</span></>}. It can't be undone.
        </p>
        {error && <div className="mt-3 text-body text-danger">{error}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button autoFocus className="btn-danger" onClick={remove} disabled={busy}>
            <Trash2 className="size-3.5" /> {busy ? 'Deleting…' : 'Delete project'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** New project (optionally with another project's settings). */
function ProjectDialog({ projects, onClose }: { projects: ProjectSummary[]; onClose: () => void }) {
  const modal = useModal(onClose)
  const [name, setName] = useState('')
  const [from, setFrom] = useState('')
  /** Where a new project goes: '' is the Artex library. */
  const [location, setLocation] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])

  async function go(label: string, fn: () => Promise<{ id: string }>) {
    setBusy(label)
    setError('')
    try {
      openProject((await fn()).id)
    } catch (e) {
      setError((e as Error).message)
      setBusy('')
    }
  }

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={onClose}>
      <form
        className="material-sheet w-[460px] max-w-full p-4"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) go('Creating…', () => api.createProject(name, from || undefined, location || undefined))
        }}
      >
        <div className="mb-4 flex items-center">
          <h2 className="text-title3 font-semibold text-fg">New project</h2>
          <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
        <div className="flex flex-col gap-2">
            <input autoFocus className="field" placeholder="Project name" value={name} onChange={(e) => setName(e.target.value)} />
            {projects.length > 0 && (
              <select
                className="field"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                title="Start with another project's brief and style notes"
              >
                <option value="">Blank settings</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    Settings of {p.name}
                  </option>
                ))}
              </select>
            )}
            <div className="flex items-center gap-2">
              <div className="field flex-1 truncate text-fg-muted" title={location || 'The Artex library folder'}>
                {location ? `${location.replace(/[\\/]+$/, '')}\\${name.trim() || '…'}` : 'Artex library'}
              </div>
              <button
                type="button"
                className="btn"
                title="Put the project folder somewhere else, e.g. in a game's repository"
                onClick={async () => {
                  setError('')
                  try {
                    const dir = await api.dialog({ kind: 'folder', title: 'Where should the project folder go?', initial: location })
                    if (dir) setLocation(dir)
                  } catch (e) {
                    setError((e as Error).message)
                  }
                }}
              >
                <FolderOpen className="size-3.5" /> Location…
              </button>
              {location && (
                <IconButton icon={X} label="Back to the Artex library" onClick={() => setLocation('')} />
              )}
            </div>
          </div>
        <div className="mt-4 flex items-center gap-2">
          {(busy || error) && <div className={error ? 'text-body text-danger' : 'text-body text-fg-muted'}>{error || busy}</div>}
          <button className="btn-primary ml-auto" disabled={!!busy || !name.trim()}>
            <Plus className="size-3.5" /> Create
          </button>
        </div>
      </form>
    </div>
  )
}

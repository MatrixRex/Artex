import { useEffect, useRef, useState } from 'react'
import { Archive, BookMarked, Brain, CircleHelp, FileArchive, History as HistoryIcon, FolderOpen, Images, ListTree, Loader2, PackageOpen, PanelLeft, PanelRight, ScrollText, Settings as Cog, WifiOff, X } from 'lucide-react'
import clsx from 'clsx'
import { api } from '../lib/api'
import { droppedFolder, exportToFolder, folderAccess, pickFolder, savedFolder, saveFolder } from '../lib/exportFolder'
import { serverEvents } from '../lib/events'
import type { Settings } from '../lib/types'
import { SettingsDialog } from '../components/SettingsDialog'
import { ErrorHelp } from '../components/ErrorHelp'
import { ContextDialog } from '../components/ContextDialog'
import { closeContextDialog, loadContext, openContextDialog, useContextDialog } from './context'
import { MemoryDialog } from '../components/MemoryDialog'
import { ArchiveDialog } from '../components/ArchiveDialog'
import { TabBar, nameTab } from '../components/TabBar'
import { IconButton, PanelHeader, Segmented, Tabs } from '../components/ui'
import { ContextBarSlot } from './contextBar'
import { LeaferCanvas } from '../leafer/LeaferCanvas'
import { Assets } from '../panels/Assets'
import { useEditingCard, useOpenView } from '../leafer/openViews'
import { Inspector } from '../panels/Inspector'
import { loadPresets, openDraft } from './prompt'
import { PromptBar } from './PromptBar'
import { focusStacks } from './boardView'
import { ChatRefView } from '../kinds/chat'
import { CardDialogs, exportAction, type CardAction } from './CardActions'
import { Library } from '../panels/Library'
import { HistoryPanel, SAVE_VERSION_EVENT } from '../panels/History'
import { attempt, loadBoard, loadRuns, notify as toast, studio, togglePanel, usePanels, useStudio, useToasts } from './store'
import { DecisionCard, RunsButton } from './Runs'
import { exportUrl, ShortcutsDialog, useHelp, useShortcuts } from './Shortcuts'
import { perfMode } from '../perf/meter'
import { LeaferPerf } from '../perf/LeaferPerf'
import { usePopover } from '../components/usePopover'

/** A system notification; clicking it brings the window forward and flies to the cards it is about. */
function notify(title: string, body: string, cards: string[]) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return
  const n = new Notification(title, { body, icon: './icon.png' })
  n.onclick = () => {
    n.close()
    if (window.artexDesktop?.focus) window.artexDesktop.focus()
    else window.focus()
    const on = new Set(studio.get().board?.stacks.map((s) => s.id))
    const ids = cards.filter((id) => on.has(id))
    if (ids.length) focusStacks(ids)
  }
}

export function Studio({ projectId }: { projectId: string }) {
  const notifyOn = useRef(true)
  const [projectSettings, setProjectSettings] = useState<Settings | null>(null)
  const board = useStudio((s) => s.board)
  const error = useStudio((s) => s.error)
  const [settings, setSettings] = useState(false)
  const context = useContextDialog((s) => s.open)
  const [memory, setMemory] = useState(false)
  const [archive, setArchive] = useState(false)
  const [leftTab, setLeftTab] = useState<'layers' | 'library' | 'history'>('layers')
  // Ctrl+S: the History tab, ready to save a version.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      setLeftTab('history')
      if (!usePanels.getState().left) togglePanel('left')
      dispatchEvent(new Event(SAVE_VERSION_EVENT))
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])
  const help = useHelp()
  useShortcuts(help.show)

  // Live updates: board revisions, job progress, finished batches.
  useEffect(() => {
    studio.set({ board: null, stacks: {}, selected: [], error: '' })
    openDraft(projectId)
    loadBoard()
    loadPresets()
    loadRuns()
    loadContext()
    let refresh: ReturnType<typeof setTimeout> | undefined
    const off = serverEvents.on((e) => {
      if (e.type === 'jobs') {
        studio.set({ jobs: e.jobs })
        // The Runs list follows the queue (a burst of changes is one reload).
        refresh ??= setTimeout(() => ((refresh = undefined), loadRuns()), 400)
      }
      else if (e.type === 'runs' && e.project === projectId) loadRuns()
      else if (e.type === 'project' && e.project === projectId && e.rev !== studio.get().board?.rev) loadBoard()
      else if (e.type === 'notify' && e.project === projectId && notifyOn.current) notify(e.title, e.body, e.cards)
    })
    const offStatus = serverEvents.onStatus((connected) => {
      studio.set({ connected })
      if (connected) loadBoard()
    })
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission()
    return () => {
      off()
      offStatus()
    }
  }, [projectId])

  useEffect(() => {
    if (!board) return
    document.title = `${board.name} · Artex`
    nameTab(projectId, board.name)
  }, [board?.name])
  useEffect(() => setProjectSettings(null), [projectId])
  // On open, and again when the Settings dialog opens (another window may have changed them).
  useEffect(() => {
    api.settings().then(setProjectSettings, () => {})
  }, [projectId, settings])
  useEffect(() => {
    notifyOn.current = projectSettings?.notify ?? true
  }, [projectSettings?.notify])
  const changeSettings = (s: Partial<Settings>) => {
    setProjectSettings((cur) => cur && { ...cur, ...s })
    api.setSettings(s).then(setProjectSettings, (e) => {
      studio.set({ error: (e as Error).message })
      api.settings().then(setProjectSettings, () => {})
    })
  }

  const panels = usePanels()
  // An open card's view has its own Layers tab (Image edit: the paint layers, Vector edit: the card's layers).
  const OpenLayers = useOpenView()?.view.layers
  // No Presets tab while a card is edited (like the prompt bar); it comes back as it was when the card closes.
  const editing = useEditingCard()
  const tab = editing && leftTab === 'library' ? 'layers' : leftTab
  const shownError = error
  if (!board) {
    return (
      <div className="flex h-full flex-col bg-canvas">
      <TabBar active={projectId} />
      <div className="grid min-h-0 flex-1 place-items-center p-8 text-center text-fg-muted">
        {shownError ? (
          <div className="flex flex-col items-center gap-3">
            <div>{friendlyError(shownError)}</div>
            <div className="flex gap-2">
              <button className="btn-primary" onClick={() => location.reload()}>
                Retry
              </button>
              <button className="btn" onClick={() => (location.hash = '')}>
                Back to projects
              </button>
            </div>
          </div>
        ) : (
          <Loader2 className="size-6 animate-spin" />
        )}
      </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-canvas text-fg">
      <TopBar
        projectId={projectId}
        history={tab === 'history' && panels.left}
        onHistory={() => {
          if (tab === 'history' && panels.left) return setLeftTab('layers')
          setLeftTab('history')
          if (!panels.left) togglePanel('left')
        }}
        onSettings={() => setSettings(true)}
        onContext={() => openContextDialog()}
        onMemory={() => setMemory(true)}
        onArchive={() => setArchive(true)}
        onHelp={help.show}
      />
      {!perfMode && <ContextBarSlot />}
      {shownError && (
        <div role="alert" className="fixed left-1/2 top-[84px] z-(--z-toast) flex max-w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 items-start gap-2 material-pop border-danger/60 px-3 py-2 text-body text-fg">
          <div className="flex max-h-[60vh] min-w-0 flex-1 flex-col gap-2 overflow-y-auto">
            <span className="break-words">{friendlyError(shownError)}</span>
            <ErrorHelp error={shownError} />
          </div>
          <button
            className="btn-ghost btn-sm btn-icon -my-0.5 shrink-0"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => studio.set({ error: '' })}
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <Toasts />
        <div className="flex min-h-0 flex-1">
          {/* Perf gate (?perf): canvas only, the same size as the Leafer page's. */}
          <aside className={clsx('flex w-60 shrink-0 flex-col border-r border-line bg-panel', (perfMode || !panels.left) && 'hidden')}>
            {tab === 'history' ? (
              // Opened from the top bar's History button; it has no tab, so its close goes back to the tabs.
              <PanelHeader icon={HistoryIcon}>
                <span className="min-w-0 flex-1 truncate font-medium">Version history</span>
                <IconButton icon={X} size="sm" label="Close version history" onClick={() => setLeftTab('layers')} />
              </PanelHeader>
            ) : (
              <Tabs
                label="Sidebar"
                value={tab}
                onChange={setLeftTab}
                tabs={[
                  // The board's cards are Assets; an open card's own layers (paint, vector) are Layers.
                  { value: 'layers', label: OpenLayers ? <><ListTree className="size-3.5" /> Layers</> : <><Images className="size-3.5" /> Assets</> },
                  ...(editing ? [] : [{ value: 'library' as const, label: <><BookMarked className="size-3.5" /> Presets</> }]),
                ]}
              />
            )}
            {tab === 'layers' ? (
              OpenLayers ? <OpenLayers shown={panels.left} /> : <Assets />
            ) : tab === 'library' ? (
              <Library />
            ) : (
              <HistoryPanel projectId={projectId} />
            )}
          </aside>
          <main className="@container relative min-w-0 flex-1">
            <LeaferCanvas key={projectId} projectId={projectId} />
            {perfMode && <LeaferPerf />}
            {!perfMode && <DecisionCard />}
            {!perfMode && board.stacks.length === 0 && board.frames.length === 0 && (
              <div className="pointer-events-none absolute inset-x-0 top-1/3 z-(--z-hint) flex justify-center px-6 text-center text-body text-fg-faint">
                <div>
                  <div className="mb-1 text-title3 font-semibold text-fg-2">An empty board</div>
                  Describe an image in the bar below and press Enter, or drop or paste images here.
                </div>
              </div>
            )}
            {!perfMode && <PromptBar />}
            <ChatRefView />
            {!perfMode && <CardDialogs />}
          </main>
          {!perfMode && panels.right && <Inspector />}
        </div>
      {help.open && <ShortcutsDialog onClose={help.hide} />}
      {settings && projectSettings && (
        <SettingsDialog
          settings={projectSettings}
          onChange={changeSettings}
          onContext={() => (setSettings(false), openContextDialog())}
          onClose={() => setSettings(false)}
        />
      )}
      {context && <ContextDialog onClose={closeContextDialog} />}
      {memory && <MemoryDialog onClose={() => setMemory(false)} />}
      {archive && <ArchiveDialog onClose={() => setArchive(false)} />}
    </div>
  )
}

/** "Failed to fetch" and the like, said as what it means here. */
export function friendlyError(e: string) {
  return /failed to fetch|networkerror|load failed/i.test(e) ? "Can't reach the Artex server. Is it running?" : e
}

/** Short confirmations, bottom right, for a few seconds. */
function Toasts() {
  const list = useToasts((s) => s.list)
  if (!list.length) return null
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-(--z-toast) flex flex-col items-end gap-2" role="status">
      {list.map((t) => (
        <div key={t.id} className="material-pop px-3 py-2 text-body text-fg">
          {t.text}
        </div>
      ))}
    </div>
  )
}

function TopBar(p: { projectId: string; history: boolean; onHistory: () => void; onSettings: () => void; onContext: () => void; onMemory: () => void; onArchive: () => void; onHelp: () => void }) {
  const { projectId, onSettings, onHelp } = p
  const board = useStudio((s) => s.board)!
  const connected = useStudio((s) => s.connected)
  const panels = usePanels()
  return (
    <TabBar
      active={projectId}
      onRename={(name) => attempt(() => api.renameProject(board.id, name))}
      left={
        <IconButton
          icon={PanelLeft}
          on={panels.left}
          label={`${panels.left ? 'Hide' : 'Show'} the sidebar (Ctrl+\\)`}
          onClick={() => togglePanel('left')}
        />
      }
      right={
        <>
          <RunsButton />
          {!connected && (
            <span className="mr-1 flex items-center gap-1 text-warn" title="Lost the connection to the studio server: retrying">
              <WifiOff className="size-3.5" /> Reconnecting
            </span>
          )}
          <ProjectMenu projectId={projectId} />
          <IconButton icon={ScrollText} label="Project context: the art style and rules new pictures follow" onClick={p.onContext} />
          <IconButton icon={Brain} label="Project memory: what earlier chats settled, which new chats know" onClick={p.onMemory} />
          <IconButton icon={Archive} label="Archive: deleted cards and pictures, still on disk" onClick={p.onArchive} />
          <IconButton icon={HistoryIcon} on={p.history} label="Version history (Ctrl+S saves a version)" onClick={p.onHistory} />
          <IconButton icon={CircleHelp} label="Keyboard shortcuts (?)" onClick={onHelp} />
          <IconButton icon={Cog} label="Settings" onClick={onSettings} />
          <IconButton
            icon={PanelRight}
            on={panels.right}
            label={`${panels.right ? 'Hide' : 'Show'} the Inspector (Ctrl+.)`}
            onClick={() => togglePanel('right')}
          />
        </>
      }
    />
  )
}

/** The project as a file: export it as one .artex file (to copy, send or keep), show its folder; Export selected: the
 *  selected cards' pictures, each its own file in the project's export folder (Chrome's folder access: picked or
 *  dropped on the menu) or all in a zip; and Export finals: the
 *  card actions' Export (Image, Vector) for every final card. */
function ProjectMenu({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const menu = usePopover(open, () => setOpen(false))
  const exportAs = async (current: boolean) => {
    setOpen(false)
    try {
      const { name, folder } = await api.exportName()
      let path: string | null
      try {
        path = await api.dialog({
          kind: 'save',
          title: current ? 'Export the current versions as an .artex file' : 'Export the project as an .artex file',
          name: current ? name.replace(/\.artex$/, ' (current).artex') : name,
          filter: 'Artex project (*.artex)|*.artex',
          initial: folder,
        })
      } catch {
        // No file dialog here: download it instead.
        location.href = api.exportUrl(current)
        return
      }
      if (!path) return
      setBusy(true)
      const r = await api.exportProject(path, current)
      toast(`Exported ${path.split(/[\\/]/).pop()} (${(r.bytes / 1048576).toFixed(1)} MB)`)
    } catch (e) {
      studio.set({ error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const item = 'menu-item group h-auto items-start py-1'
  const stacks = useStudio((s) => s.stacks)
  const finals = Object.values(stacks).filter((s) => s.final)
  const finalsExport = exportAction(finals, 'Export finals')
  const selected = useStudio((s) => s.selected)
  const picked = selected.map((id) => stacks[id]).filter((s) => s?.image).map((s) => s!.id)
  const [format, setFormat] = useState<'' | 'png' | 'webp' | 'jpg'>('')
  const [folder, setFolder] = useState<FileSystemDirectoryHandle | null>(null)
  const [dropping, setDropping] = useState(false)
  useEffect(() => {
    if (open) savedFolder(projectId).then(setFolder)
  }, [open, projectId])
  /** Into the project's folder (Chrome's picker the first time, or `to` when one was dropped or picked). */
  const toFolder = async (to?: FileSystemDirectoryHandle | 'pick') => {
    try {
      const dir = to === 'pick' || (!to && !folder) ? await pickFolder(folder) : (to ?? folder)
      if (!dir) return
      if (dir !== folder) {
        await saveFolder(projectId, dir)
        setFolder(dir)
      }
      setBusy(true)
      const r = await exportToFolder(dir, picked, format || undefined)
      setOpen(false)
      toast(`Exported ${r.files} file${r.files === 1 ? '' : 's'} to ${dir.name}`)
    } catch (e) {
      // A dropped folder can't ask for permission (Chrome wants a click): it is kept, and the next click asks.
      if ((e as DOMException).name === 'SecurityError') toast('Folder set: click Export to folder to save there')
      else studio.set({ error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDropping(false)
    const dir = await droppedFolder(e)
    if (!dir) return toast('Drop a folder here, not a file')
    if (!picked.length) {
      await saveFolder(projectId, dir)
      setFolder(dir)
      return toast(`Export folder set to ${dir.name}`)
    }
    await toFolder(dir)
  }
  const row = (x: CardAction, i: number) => {
    const cls = 'menu-item pl-6'
    const done = () => setOpen(false)
    return x.href ? (
      <a key={i} className={cls} href={x.href} title={x.hint} onClick={done}>
        {x.label}
      </a>
    ) : (
      <button key={i} className={cls} disabled={x.disabled} title={x.hint} onClick={() => (done(), void x.run?.())}>
        {x.label}
      </button>
    )
  }
  return (
    <div className="relative" ref={menu}>
      <IconButton icon={busy ? Loader2 : FileArchive} on={open} label={busy ? 'Exporting…' : 'Export: the project, the selected cards, the finals'} onClick={() => setOpen((v) => !v)} />
      {open && (
        <div className="menu absolute right-0 top-full z-(--z-dropdown) mt-1 max-h-[80vh] w-80 overflow-y-auto">
          <button className={item} disabled={busy} onClick={() => exportAs(false)}>
            <PackageOpen className="mt-0.5 size-4 shrink-0" />
            <span>
              Export as .artex…
              <div className="text-caption text-fg-faint group-hover:text-on-accent/80">The whole project in one file, every version</div>
            </span>
          </button>
          <button className={item} disabled={busy} onClick={() => exportAs(true)}>
            <PackageOpen className="mt-0.5 size-4 shrink-0" />
            <span>
              Export current versions only…
              <div className="text-caption text-fg-faint group-hover:text-on-accent/80">A smaller file: each card's version on show, no history</div>
            </span>
          </button>
          <div className="menu-sep" />
          <div className="menu-label flex items-center justify-between gap-2">
            <span className="whitespace-nowrap">Export selected{picked.length ? ` (${picked.length})` : ': select cards first'}</span>
            <Segmented
              value={format}
              onChange={setFormat}
              options={(['', 'png', 'webp', 'jpg'] as const).map((f) => ({ value: f, label: f ? (f === 'webp' ? 'WebP' : f.toUpperCase()) : 'As made', title: f ? `Converted to ${f.toUpperCase()}` : 'Each picture as made' }))}
            />
          </div>
          <div
            className={clsx('rounded-inner border border-dashed', dropping ? 'border-sel bg-control' : 'border-transparent')}
            onDragOver={(e) => {
              if (![...e.dataTransfer.types].includes('Files')) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              setDropping(true)
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
            onDrop={onDrop}
          >
            <button className={item} disabled={busy || !picked.length || !folderAccess()} onClick={() => toFolder()}>
              <FolderOpen className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">
                {folder ? `Export to ${folder.name}` : 'Export to folder…'}
                <div className="text-caption text-fg-faint group-hover:text-on-accent/80">
                  {dropping ? 'Drop to export here' : folder ? 'Each its own file · or drop another folder here' : 'Each its own file · or drop a folder here'}
                </div>
              </span>
            </button>
            {folder && (
              <div className="pb-1 pl-6">
                <button className="btn-ghost btn-sm" disabled={busy || !picked.length} onClick={() => toFolder('pick')}>
                  Other folder…
                </button>
              </div>
            )}
          </div>
          {picked.length ? (
            <a className={item} href={exportUrl(picked, 'zip', false, format || undefined)} onClick={() => setOpen(false)}>
              <FileArchive className="mt-0.5 size-4 shrink-0" />
              <span>
                Download as zip
                <div className="text-caption text-fg-faint group-hover:text-on-accent/80">All in one .zip file</div>
              </span>
            </a>
          ) : (
            <button className={item} disabled>
              <FileArchive className="mt-0.5 size-4 shrink-0" />
              <span>Download as zip</span>
            </button>
          )}
          <div className="menu-sep" />
          <div className="menu-label">
            Export finals{finals.length ? ` (${finals.length})` : ': mark cards final first (Shift+A)'}
          </div>
          {finalsExport?.sub?.map((g) => (
            <div key={g.label}>
              <div className="px-2 pt-1 text-caption text-fg-muted" title={g.hint}>
                {g.label}
              </div>
              {g.sub?.map(row)}
            </div>
          ))}
          <div className="menu-sep" />
          <button
            className={item}
            onClick={() => {
              setOpen(false)
              attempt(() => api.revealProject(projectId))
            }}
          >
            <FolderOpen className="mt-0.5 size-4 shrink-0" /> Show in Explorer
          </button>
        </div>
      )}
    </div>
  )
}


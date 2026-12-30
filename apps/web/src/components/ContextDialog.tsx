import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { AlertTriangle, FileDown, FileText, ImagePlus, FolderGit2, FolderOpen, Globe, Link2Off, Loader2, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react'
import { api, contextRefUrl, importImageUrl } from '../lib/api'
import { CONTEXT_KINDS, CONTEXT_TEMPLATES, CONTEXT_USES, type ContextFolder, type ContextImport, type ContextLink, type ContextModule, type ContextProposal, type ContextUse, type ProjectContext } from '../lib/types'
import { notify, useStudio } from '../studio/store'
import { setProjectContext, useContextDialog, whenLine } from '../studio/context'
import { usePopover } from './usePopover'
import { useModal } from './useModal'
import { IconButton, Segmented } from './ui'

function ago(ms: number) {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

const size = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const isPage = (url: string) => /^https?:\/\//i.test(url)
/** A guide with only headings (a new module's sections): nothing written yet. */
const written = (body: string) => body.split('\n').some((l) => l.trim() && !/^#+\s/.test(l))


/** A linked doc: where it is, how much text it gave and when it was read, or why it couldn't be. */
export function ContextLinkRow({ link, onRemove }: { link: ContextLink; onRemove?: () => void }) {
  const Icon = isPage(link.url) ? Globe : FileText
  return (
    <div className="group flex items-center gap-2 py-1 pr-2 pl-3 hover:bg-hover">
      <Icon className="size-3.5 shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-fg-2" title={link.url}>
          {link.url}
        </div>
        {link.error ? (
          <div className="truncate text-caption text-danger" title={link.error}>
            {link.error}
            {link.chars ? ` (using the copy from ${ago(link.fetched)})` : ''}
          </div>
        ) : (
          <div className="text-caption text-fg-faint">
            {link.fetched ? `${size(link.chars)} characters · ${isPage(link.url) ? 'fetched' : 'changed'} ${ago(link.fetched)}` : 'Read when saved'}
          </div>
        )}
      </div>
      {onRemove && (
        <span className="hidden shrink-0 group-hover:flex">
          <IconButton icon={Trash2} size="sm" label="Remove the link" onClick={onRemove} />
        </span>
      )}
    </div>
  )
}

/** A module in the list: its name and when it applies. */
export function ModuleRow({ m, selected, onClick }: { m: Pick<ContextModule, 'name' | 'use' | 'kinds' | 'when' | 'hidden'>; selected?: boolean; onClick?: () => void }) {
  return (
    <button className={clsx('flex w-full flex-col py-1 pr-2 pl-3 text-left transition', selected ? 'bg-sel/15' : 'hover:bg-hover', m.hidden && 'opacity-60')} onClick={onClick}>
      <span className={clsx('truncate text-body', selected ? 'text-fg' : 'text-fg-2')}>{m.name}</span>
      <span className="truncate text-caption text-fg-faint">{m.hidden ? "Replaced by the project's own" : whenLine(m)}</span>
    </button>
  )
}

/** A linked folder's heading: where it is, and what isn't right with it on this computer. */
export function FolderHeading({ f, onLocate, onRemove }: { f: Pick<ContextFolder, 'path' | 'abs' | 'found' | 'changed'>; onLocate?: () => void; onRemove?: () => void }) {
  return (
    <div className="group flex flex-col gap-0.5 pt-3 pr-2 pb-1 pl-3">
      <div className="flex items-center gap-2">
        <FolderGit2 className="size-3.5 shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate text-caption font-medium text-fg-faint" title={f.abs}>
          {f.path.split('/').filter(Boolean).slice(-2).join('/') || f.path}
        </span>
        {onRemove && (
          <span className="hidden shrink-0 group-hover:flex">
            <IconButton icon={Link2Off} size="sm" label="Unlink the folder (its files stay)" onClick={onRemove} />
          </span>
        )}
      </div>
      {!f.found ? (
        <button className="flex items-center gap-1 text-left text-caption text-danger hover:underline" onClick={onLocate}>
          <AlertTriangle className="size-3" /> Not on this computer: locate it…
        </button>
      ) : f.changed ? (
        <span className="text-caption text-warn" title="Commit and push them in that repository so the team gets them">
          {f.changed} file{f.changed === 1 ? '' : 's'} changed, not committed
        </span>
      ) : null}
    </div>
  )
}

interface Draft {
  id: string
  folder: string
  name: string
  use: ContextUse
  kinds: string[]
  when: string
  links: string[]
  body: string
}

const draftOf = (m: ContextModule): Draft => ({ id: m.id, folder: m.folder, name: m.name, use: m.use, kinds: m.kinds, when: m.when, links: m.links.map((l) => l.url), body: m.body })
const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b)
const fromTemplate = (id: string, folder: string): Draft => {
  const t = CONTEXT_TEMPLATES.find((x) => x.id === id)!
  return { id: '', folder, name: t.name, use: t.use, kinds: t.kinds, when: t.when, links: [], body: t.sections.map((s) => `## ${s}\n\n`).join('') }
}

/** The project context: guide modules (Markdown files) in the project's context/ folder and in folders linked from
 *  elsewhere (a game repo's art guides), each saying when it applies. Left: the modules by folder, New module and Link
 *  folder; right: the open module (its name, when it applies, its guide, links), written by hand or by the AI from the
 *  selected cards. The switches, folders and deletes apply at once; a module on Save. */
export function ContextDialog({ onClose }: { onClose: () => void }) {
  const selected = useStudio((s) => s.selected)
  const stacks = useStudio((s) => s.board?.stacks ?? [])
  const refs = selected.filter((id) => stacks.some((s) => s.id === id && s.image))
  const [ctx, setCtx] = useState<ProjectContext | null>(null)
  const [open, setOpen] = useState<Draft | null>(null)
  // The right pane imports a guide instead of showing a module.
  const [importing, setImporting] = useState(false)
  const [orig, setOrig] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<'' | 'draft' | 'save' | 'other'>('')
  const [error, setError] = useState('')
  // The template a new module started from (what the AI writes it about); '' for a saved one.
  const [template, setTemplate] = useState('')
  const dirty = !!open && (!open.id || !orig || !same(open, orig))

  const run = async <T,>(what: typeof busy, fn: () => Promise<T>) => {
    setBusy(what)
    setError('')
    try {
      return await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const take = (c: ProjectContext | undefined) => {
    if (!c) return
    setCtx(c)
    setProjectContext(c)
  }
  const show = (m: ContextModule | null) => {
    const d = m ? draftOf(m) : null
    setTemplate('')
    setImporting(false)
    setOpen(d)
    setOrig(d)
  }

  // Edit first on a module an agent proposed in a chat: the dialog opens on it, not saved yet.
  const proposal = useContextDialog((s) => s.proposal)
  useEffect(() => {
    run('other', api.context).then((c) => {
      if (!c) return
      take(c)
      const pr = proposal?.proposal
      const target = pr?.module ? c.modules.find((m) => m.id === pr.module && m.folder === pr.folder) : undefined
      if (!pr) return show(c.modules.find((m) => !m.hidden) ?? null)
      setOpen({ id: pr.module, folder: pr.folder, name: pr.name, use: pr.use, kinds: pr.kinds, when: pr.when, links: pr.links, body: pr.body })
      setOrig(target ? draftOf(target) : null)
    })
  }, [])

  const leave = () => !dirty || confirm('Leave without saving the changes to this module?')
  const close = () => leave() && onClose()
  const modal = useModal(close)
  const pick = (m: ContextModule) => leave() && show(m)
  const startNew = (t: string, folder = '') => {
    if (!leave()) return
    const d = fromTemplate(t, folder)
    setOpen(d)
    setOrig(d)
    setTemplate(t)
    setImporting(false)
  }
  const set = (patch: Partial<Draft>) => open && setOpen({ ...open, ...patch })

  const save = async () => {
    if (!open) return
    const r = await run('save', () => api.saveModule({ ...open, id: open.id || undefined }))
    if (!r) return
    let c = r.context
    // A proposal from a chat: its cards' pictures go in too, and the chat shows it done.
    if (proposal && (open.id === proposal.proposal.module || !open.id)) {
      if (proposal.proposal.cards.length) c = (await run('other', () => api.contextRefs({ folder: open.folder, id: r.id, add: proposal.proposal.cards }))) ?? c
      await run('other', () => api.settleProposal(proposal.chat, proposal.at, 'done', r.id))
      useContextDialog.setState({ proposal: null })
    }
    take(c)
    show(c.modules.find((m) => m.id === r.id && m.folder === open.folder) ?? null)
    notify(`Saved ${open.name}`)
  }
  const remove = async () => {
    if (!open?.id || !confirm(`Delete the module “${open.name}”? Its file is deleted${open.folder ? ' from the linked folder' : ''}.`)) return
    const c = await run('other', () => api.deleteModule(open.folder, open.id))
    if (c) (take(c), show(c.modules.find((m) => !m.hidden) ?? null))
  }
  const draft = async () => {
    if (!open) return
    const r = await run('draft', () => api.draftContext({ cards: refs, text: written(open.body) ? open.body : '', template: template || undefined, name: open.name, when: open.when }))
    if (r) set({ body: r.text })
  }
  const linkFolder = async () => {
    const dir = await api.dialog({ kind: 'folder', title: 'A folder of context modules (.md), such as the art guides in the game repo' })
    if (dir) take(await run('other', () => api.contextFolders({ add: dir })))
  }
  const locate = async (f: ContextFolder) => {
    const dir = await api.dialog({ kind: 'folder', title: `Where is ${f.path} on this computer?` })
    if (dir) take(await run('other', () => api.contextFolders({ locate: f.id, path: dir })))
  }
  const unlink = async (f: ContextFolder) => {
    if (confirm(`Unlink ${f.path}? Its files stay where they are.`)) take(await run('other', () => api.contextFolders({ remove: f.id })))
  }

  const own = ctx?.modules.filter((m) => !m.folder) ?? []
  const isOpen = (m: ContextModule) => !!open && open.id === m.id && open.folder === m.folder
  const openModule = open && ctx ? ctx.modules.find((m) => m.id === open.id && m.folder === open.folder) : undefined

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={close}>
      <div className="material-sheet flex h-[min(720px,calc(100dvh-32px))] w-[960px] max-w-full flex-col p-4" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-center">
          <h2 className="text-title3 font-semibold text-fg">Project context</h2>
          <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={close} />
        </div>
        <div className="mb-3 t-hint">
          Your team's guides, one module per kind of picture. Each picture gets the modules that apply to it; chats, plans and Detect read them all.
        </div>
        {!ctx ? (
          <div className="grid flex-1 place-items-center text-fg-faint">
            {error ? <span className="text-danger">{error}</span> : <Loader2 className="size-4 animate-spin" />}
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
              <label className="flex items-center gap-2 text-body text-fg-2">
                <input type="checkbox" checked={ctx.use} onChange={(e) => run('other', () => api.setContext({ use: e.target.checked })).then(take)} />
                New pictures use it
              </label>
              <label className="flex items-center gap-2 text-body text-fg-2" title="When no module was picked for a picture (prompt bar, frame or its type), the AI picks the Auto modules that fit its prompt">
                <input type="checkbox" checked={ctx.autoPick} disabled={!ctx.use} onChange={(e) => run('other', () => api.setContext({ autoPick: e.target.checked })).then(take)} />
                The AI picks modules when nothing else does
              </label>
              {ctx.modules.some((m) => m.links.some((l) => isPage(l.url))) && (
                <button className="btn-ghost btn-sm ml-auto" disabled={!!busy} onClick={() => run('other', api.refreshContext).then(take)}>
                  <RefreshCw className="size-3.5" /> Fetch linked pages
                </button>
              )}
            </div>
            <div className="flex min-h-0 flex-1 gap-4">
              <div className="flex w-60 shrink-0 flex-col rounded-pop border border-line">
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1">
                  <div className="pt-2 pr-2 pb-1 pl-3 text-caption font-medium text-fg-faint" title={ctx.dir}>
                    This project
                  </div>
                  {own.map((m) => (
                    <ModuleRow key={`p:${m.id}`} m={m} selected={isOpen(m)} onClick={() => pick(m)} />
                  ))}
                  {!own.length && <div className="py-1 pl-3 text-caption text-fg-ghost">No modules yet</div>}
                  {ctx.folders.map((f) => (
                    <div key={f.id}>
                      <FolderHeading f={f} onLocate={() => locate(f)} onRemove={() => unlink(f)} />
                      {ctx.modules
                        .filter((m) => m.folder === f.id)
                        .map((m) => (
                          <ModuleRow key={`${f.id}:${m.id}`} m={m} selected={isOpen(m)} onClick={() => pick(m)} />
                        ))}
                      {f.found && !ctx.modules.some((m) => m.folder === f.id) && <div className="py-1 pl-3 text-caption text-fg-ghost">No .md files in it</div>}
                    </div>
                  ))}
                  {open && !open.id && (
                    <div className="bg-sel/15 py-1 pr-2 pl-3">
                      <div className="truncate text-body text-fg">{open.name}</div>
                      <div className="text-caption text-fg-faint">New, not saved</div>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1 border-t border-line p-1">
                  <NewModuleMenu hasProject={own.some((m) => m.id === 'project' && m.file)} onPick={(t) => startNew(t)} />
                  <button
                    className="btn-ghost btn-sm"
                    title="Import a style guide made elsewhere: the AI splits it into modules for you to review"
                    onClick={() => leave() && (setOpen(null), setOrig(null), setImporting(true))}
                  >
                    <FileDown className="size-3.5" /> Import…
                  </button>
                  <button className="btn-ghost btn-sm" onClick={linkFolder} title="Link a folder of modules kept elsewhere, such as the art guides in the game's repository; they are read where they are">
                    <FolderOpen className="size-3.5" /> Link folder…
                  </button>
                </div>
              </div>
              {importing ? (
                <ImportPanel
                  folders={ctx.folders}
                  modules={ctx.modules}
                  onDone={(c, folder, id) => {
                    take(c)
                    show(c.modules.find((m) => m.id === id && m.folder === folder) ?? null)
                  }}
                />
              ) : open ? (
                <ModuleEditor
                  d={open}
                  set={set}
                  module={openModule}
                  onRefs={(b) => run('other', () => api.contextRefs({ folder: open.folder, id: open.id, ...b })).then(take)}
                  refIds={refs}
                  folders={ctx.folders}
                  refs={refs.length}
                  selected={selected.length}
                  busy={busy}
                  onDraft={draft}
                />
              ) : (
                <div className="flex flex-1 flex-col justify-center p-3 text-body text-fg-faint">
                  <div className="mb-1 text-title3 font-semibold text-fg">No module open</div>
                  Start with New module: Project for the style every picture shares, then one per kind of picture (Icons, UI, 3D reference…). Or link the folder your team keeps its guides in.
                </div>
              )}
            </div>
            {error && <div className="mt-3 rounded-pop border border-danger/40 bg-danger/10 px-3 py-2 text-body text-danger">{error}</div>}
          </>
        )}
        <div className="mt-4 flex items-center justify-end gap-2">
          {open?.id && (
            <button className="btn-ghost mr-auto" disabled={!!busy} onClick={remove}>
              <Trash2 className="size-3.5" /> Delete module
            </button>
          )}
          <button className="btn" onClick={close}>
            {dirty ? 'Cancel' : 'Close'}
          </button>
          <button className="btn-primary" disabled={!dirty || !open?.name.trim() || !!busy} onClick={save}>
            {busy === 'save' && <Loader2 className="size-3.5 animate-spin" />}
            Save
          </button>
        </div>
      </div>
    </div>
  )
}

/** Import guide: a file or link, where the modules go, then the AI's proposed modules to keep, rename or trim before
 *  they are written. */
function ImportPanel({ folders, modules, onDone }: { folders: ContextFolder[]; modules: ContextModule[]; onDone: (ctx: ProjectContext, folder: string, firstId: string) => void }) {
  const [src, setSrc] = useState('')
  const [target, setTarget] = useState('')
  const [newDir, setNewDir] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [res, setRes] = useState<ContextImport | null>(null)
  const [list, setList] = useState<(ContextProposal & { keep: boolean })[]>([])
  const run = async <T,>(what: string, fn: () => Promise<T>) => {
    setBusy(what)
    setError('')
    try {
      return await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const choose = async () => {
    const file = await api.dialog({ kind: 'open', title: 'A style guide to import', filter: 'Guides (*.md;*.txt;*.docx;*.html;*.zip)|*.md;*.markdown;*.txt;*.docx;*.html;*.htm;*.zip' })
    if (file) setSrc(file)
  }
  const read = async () => {
    const s = src.trim()
    const r = await run('Reading the guide and splitting it into modules…', () => api.importGuide(/^https?:\/\//i.test(s) ? { url: s } : { file: s }))
    if (r) (setRes(r), setList(r.proposals.map((x) => ({ ...x, keep: true }))))
  }
  const pickTarget = async (v: string) => {
    if (v !== 'new') return (setTarget(v), setNewDir(''))
    const dir = await api.dialog({ kind: 'folder', title: 'The folder to put the modules in (it is linked to the project), such as one in the game repo' })
    if (dir) (setTarget('new'), setNewDir(dir))
  }
  const create = async () => {
    if (!res) return
    const modules = list.filter((x) => x.keep).map(({ keep: _k, ...m }) => m)
    const r = await run('Writing the modules…', () => api.createImported(res.id, target === 'new' ? { newFolder: newDir, modules } : { folder: target, modules }))
    if (r) onDone(r.context, r.folder, r.made[0])
  }
  const edit = (i: number, patch: Partial<ContextProposal & { keep: boolean }>) => setList(list.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const kept = list.filter((x) => x.keep).length
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
      <div>
        <div className="t-title">Import a guide</div>
        <div className="t-hint">
          A style guide made elsewhere: Markdown, text, a web page, Word (.docx), a Notion or Confluence export (.zip), or a link (Google Doc, GitHub file, any page). The AI splits it into modules and picks their reference pictures from it; nothing is written until you create them.
        </div>
      </div>
      {!res ? (
        <>
          <label className="lbl">
            The guide
            <span className="flex items-center gap-2">
              <input className="field min-w-0 flex-1" value={src} placeholder="A link, or a file (Choose…)" onChange={(e) => setSrc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && src.trim() && read()} />
              <button className="btn" onClick={choose}>
                Choose…
              </button>
            </span>
          </label>
          <label className="lbl">
            Put the modules in
            <select className="field" value={target} onChange={(e) => pickTarget(e.target.value)}>
              <option value="">This project (context/)</option>
              {folders
                .filter((f) => f.found)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.path}
                  </option>
                ))}
              <option value="new">{newDir ? `${newDir} (linked)` : 'Another folder… (linked, such as one in the game repo)'}</option>
            </select>
          </label>
          <div className="flex items-center gap-2">
            <button className="btn-ai" disabled={!src.trim() || !!busy} onClick={read}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} Read and split
            </button>
            <span className="t-hint">{busy}</span>
          </div>
        </>
      ) : (
        <>
          <div className="text-callout text-fg-muted">
            {res.proposals.length} module{res.proposals.length === 1 ? '' : 's'} from “{res.title}”{res.pictures ? `, ${res.pictures} picture${res.pictures === 1 ? '' : 's'} in it` : ''}.{' '}
            {res.leftOut && <span className="text-fg-faint">Left out: {res.leftOut}</span>}
          </div>
          {list.map((m, i) => (
            <div key={m.id} className={clsx('flex flex-col gap-2 rounded-pop border border-line p-3', !m.keep && 'opacity-60')}>
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={m.keep} onChange={(e) => edit(i, { keep: e.target.checked })} title="Create this module" />
                <input className="field h-6 min-w-0 flex-1 py-0 text-callout" value={m.name} onChange={(e) => edit(i, { name: e.target.value })} />
                <span className="shrink-0 text-caption text-fg-faint">{whenLine(m)}</span>
              </div>
              {m.when && <div className="text-caption text-fg-faint">For {m.when}</div>}
              {target !== 'new' && modules.some((x) => x.folder === target && x.id === m.id) && (
                <div className="text-caption text-warn">There is a “{m.id}” module there already: this one is added next to it (untick it to keep only yours).</div>
              )}
              {m.images.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {m.images.map((n) => (
                    <span key={n} className="checker grid size-12 place-items-center overflow-hidden rounded-inner border border-line">
                      <img src={importImageUrl(res.id, n)} className="max-h-full max-w-full object-contain" />
                    </span>
                  ))}
                </div>
              )}
              <textarea className="field resize-y" rows={5} spellCheck={false} value={m.body} disabled={!m.keep} onChange={(e) => edit(i, { body: e.target.value })} />
            </div>
          ))}
          <div className="flex items-center gap-2">
            <span className="t-hint min-w-0 flex-1 truncate">
              Into {target === 'new' ? newDir : target ? folders.find((f) => f.id === target)?.path : "this project's context/ folder"}
            </span>
            <button className="btn" disabled={!!busy} onClick={() => (setRes(null), setList([]))}>
              Back
            </button>
            <button className="btn-primary" disabled={!kept || !!busy} onClick={create}>
              {busy && <Loader2 className="size-3.5 animate-spin" />} Create {kept} module{kept === 1 ? '' : 's'}
            </button>
          </div>
        </>
      )}
      {error && <div className="rounded-pop border border-danger/40 bg-danger/10 px-3 py-2 text-body text-danger">{error}</div>}
    </div>
  )
}

function NewModuleMenu({ hasProject, onPick }: { hasProject: boolean; onPick: (template: string) => void }) {
  const [open, setOpen] = useState(false)
  const menu = usePopover(open, () => setOpen(false))
  return (
    <div className="relative" ref={menu}>
      <button className="btn-ghost btn-sm" onClick={() => setOpen((v) => !v)}>
        <Plus className="size-3.5" /> New module
      </button>
      {open && (
        <div className="menu absolute bottom-full left-0 z-10 mb-1 w-64">
          {CONTEXT_TEMPLATES.filter((t) => !(hasProject && t.id === 'project')).map((t) => (
            <button
              key={t.id}
              className="menu-item group h-auto flex-col items-start gap-0 py-1"
              onClick={() => {
                setOpen(false)
                onPick(t.id)
              }}
            >
              <span className="text-body">{t.name}</span>
              <span className="line-clamp-1 text-caption text-fg-faint group-hover:text-on-accent/80">{t.when || 'An empty module'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function ModuleEditor(p: {
  d: Draft
  set: (patch: Partial<Draft>) => void
  module?: ContextModule
  folders: ContextFolder[]
  refs: number
  refIds: string[]
  selected: number
  busy: string
  onDraft: () => void
  onRefs: (b: { add?: string[]; remove?: string }) => void
}) {
  const { d, set, module: m } = p
  const [link, setLink] = useState('')
  const addLink = () => {
    const url = link.trim()
    if (!url || d.links.includes(url)) return
    set({ links: [...d.links, url] })
    setLink('')
  }
  const linkState = (url: string): ContextLink => m?.links.find((l) => l.url === url) ?? { url, chars: 0, error: '', fetched: 0 }
  const toggleKind = (k: string) => set({ kinds: d.kinds.includes(k) ? d.kinds.filter((x) => x !== k) : [...d.kinds, k] })
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
      {m?.hidden && (
        <div className="rounded-pop border border-line bg-raised px-3 py-2 text-callout text-fg-muted">
          The project has its own “{m.id}” module, which is used instead of this one.
        </div>
      )}
      <div className="flex items-end gap-3">
        <label className="lbl min-w-0 flex-1">
          Name
          <input className="field" value={d.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        {!d.id && p.folders.some((f) => f.found) && (
          <label className="lbl w-56">
            Save in
            <select className="field" value={d.folder} onChange={(e) => set({ folder: e.target.value })}>
              <option value="">This project</option>
              {p.folders
                .filter((f) => f.found)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.path}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      {m?.file && <div className="-mt-2 truncate text-caption text-fg-ghost" title={m.file}>{m.file}</div>}
      <div className="flex flex-col gap-2">
        <span className="text-caption font-medium text-fg-faint">Applies</span>
        <Segmented size="sm" className="self-start" value={d.use} onChange={(use) => set({ use })} options={CONTEXT_USES.map((u) => ({ value: u.value, label: u.label, title: u.hint }))} />
        {d.use === 'auto' && (
          <>
            <div className="flex flex-wrap gap-1">
              {CONTEXT_KINDS.map((k) => (
                <button key={k.value} className={clsx('chip', d.kinds.includes(k.value) && 'chip-on')} title={k.hint} onClick={() => toggleKind(k.value)}>
                  {k.label}
                </button>
              ))}
            </div>
            <input
              className="field"
              value={d.when}
              placeholder="What it is for, in a few words: the AI picks it by this (e.g. inventory and skill icons)"
              onChange={(e) => set({ when: e.target.value })}
            />
          </>
        )}
        {d.use === 'manual' && <span className="t-hint">Used when it is picked in the prompt bar, or for a frame (right-click the frame).</span>}
      </div>
      <label className="lbl flex min-h-60 flex-1 flex-col">
        <span className="flex items-center gap-2">
          Guide
          <span className="ml-auto tabular-nums text-fg-ghost">{size(d.body.length)}</span>
        </span>
        <textarea className="field min-h-0 flex-1 resize-none" spellCheck={false} value={d.body} onChange={(e) => set({ body: e.target.value })} />
      </label>
      <div className="flex items-center gap-2">
        <button
          className="btn-ai"
          disabled={!p.refs || !!p.busy}
          title={p.refs ? 'The AI studies the selected cards and writes this module; review it, then Save' : 'Select reference cards on the board first'}
          onClick={p.onDraft}
        >
          {p.busy === 'draft' ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          {written(d.body) ? 'Update' : 'Write'} from {p.refs || 'the'} selected card{p.refs === 1 ? '' : 's'}
        </button>
        <span className="t-hint">
          {p.busy === 'draft' ? 'Studying the references…' : p.refs ? '' : p.selected ? 'The selected cards have no picture yet.' : 'Select reference pictures on the board to have the AI write it.'}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <span className="flex items-center gap-2 text-caption font-medium text-fg-faint">
          Reference pictures
          <span className="font-normal text-fg-ghost">Up to 4 go with each picture that uses this module; they are kept next to its file</span>
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {(m?.refs ?? []).map((r) => (
            <span key={r} className="group checker relative grid size-16 place-items-center overflow-hidden rounded-inner border border-line" title={r}>
              <img src={contextRefUrl(m!.folder, m!.id, r, `${m!.refs.length}`)} className="max-h-full max-w-full object-contain" />
              <button
                onClick={() => p.onRefs({ remove: r })}
                className="absolute right-0.5 top-0.5 grid size-4 place-items-center rounded-full bg-control-on text-fg opacity-0 shadow-pop transition group-hover:opacity-100"
                aria-label="Take off this reference picture"
                title="Take off this reference picture"
              >
                <X className="size-2.5" />
              </button>
            </span>
          ))}
          <button
            className="btn-ghost btn-sm"
            disabled={!d.id || !p.refs || !!p.busy}
            title={!d.id ? 'Save the module first' : p.refs ? 'Copy the selected cards’ pictures in as reference pictures' : 'Select cards with a picture on the board first'}
            onClick={() => p.onRefs({ add: p.refIds })}
          >
            <ImagePlus className="size-3.5" /> Add {p.refs || ''} selected card{p.refs === 1 ? '' : 's'}
          </button>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-caption font-medium text-fg-faint">Linked docs, added to this module (read again when they change; pages every 10 minutes)</span>
        {d.links.length > 0 && (
          <div className="flex flex-col overflow-hidden rounded-pop border border-line py-1">
            {d.links.map((u) => (
              <ContextLinkRow key={u} link={linkState(u)} onRemove={() => set({ links: d.links.filter((x) => x !== u) })} />
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <input
            className="field min-w-0 flex-1"
            value={link}
            placeholder="A Google Doc, GitHub file or web page link, or a file path"
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addLink()}
          />
          <button className="btn" disabled={!link.trim()} onClick={addLink}>
            Link
          </button>
        </div>
      </div>
    </div>
  )
}

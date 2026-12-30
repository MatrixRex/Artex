/** The edit modes' one layout (Image edit, Vector edit; catalogue "Edit mode", "Edit bar"): the context bar has the
 *  card's menus joined at its left, then the tool on, its options (24 px boxes and strips: components/PropGrid.tsx,
 *  StripButton) and its hint, and Done at the right end; the left sidebar has the card's layers (EditLayers, LayerRow);
 *  the Inspector has what is selected and what can be done to it, under EditHeader. With a sidebar hidden, its panel
 *  floats over the canvas on the same side (EditFloat). */
import { Fragment, useState, type ButtonHTMLAttributes, type ComponentType, type HTMLAttributes, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Download, Eye, EyeOff, Lock, LockOpen } from 'lucide-react'
import clsx from 'clsx'
import { PanelHeader } from './ui'
import { usePopover } from './usePopover'
import { BarSep } from '../studio/contextBar'

type Icon = ComponentType<{ className?: string }>

export interface MenuItem {
  label: string
  title?: string
  keys?: string
  disabled?: boolean
  danger?: boolean
  /** A separator before it. */
  sep?: boolean
  onClick(): void
}

/** A dropdown in the context bar, joined with the card menu in EditBar's strip, and a menu under it. */
export function BarMenu({ label, icon: I, title, items, className }: { label: ReactNode; icon?: Icon; title?: string; items: MenuItem[]; className?: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const root = usePopover<HTMLSpanElement>(!!at, () => setAt(null))
  return (
    <span ref={root} className="flex shrink-0">
      <button
        className={clsx('btn-ghost btn-sm h-full rounded-none', at && 'bg-control-on text-fg', className)}
        title={title}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setAt(at ? null : { x: r.left, y: r.bottom + 4 })
        }}
      >
        {I && <I className="size-3.5" />} {label} <ChevronDown className="size-3 text-fg-faint" />
      </button>
      {at && (
        <div role="menu" className="menu fixed z-(--z-popover) min-w-48" style={{ left: at.x, top: at.y }}>
          <MenuItems items={items} pick={(it) => (setAt(null), it.onClick())} />
        </div>
      )}
    </span>
  )
}

function MenuItems({ items, pick }: { items: MenuItem[]; pick: (it: MenuItem) => void }) {
  return (
    <>
      {items.map((it) => (
        <Fragment key={it.label}>
          {it.sep && <div className="menu-sep" />}
          <button
            role="menuitem"
            className={clsx('menu-item group', it.danger && 'menu-item-danger')}
            disabled={it.disabled}
            title={it.title}
            onClick={() => pick(it)}
          >
            <span className="flex-1 text-left">{it.label}</span>
            {it.keys && <span className="ml-auto text-callout text-fg-faint group-hover:text-on-accent/70">{it.keys}</span>}
          </button>
        </Fragment>
      ))}
    </>
  )
}

export interface ExportSpec {
  formats: { v: string; label: string; scaled?: boolean }[]
  format: string
  scale: number
  scales: number[]
  title: string
  run(format: string, scale: number): Promise<unknown>
}

/** The card menu, first in the bar: the card's name, with what applies to the whole card (Import…, Export…). Export…
 *  turns it into the export form (format, scale for the formats that have one, Export). */
export function CardMenu({ icon: I, name, items = [], exporter }: { icon: Icon; name: string; items?: MenuItem[]; exporter?: ExportSpec }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const [exporting, setExporting] = useState(false)
  const [format, setFormat] = useState(exporter?.format ?? '')
  const [scale, setScale] = useState(exporter?.scale ?? 1)
  const [busy, setBusy] = useState(false)
  const close = () => (setAt(null), setExporting(false))
  const root = usePopover<HTMLSpanElement>(!!at, close)
  const all: MenuItem[] = exporter ? [...items, { label: 'Export…', title: exporter.title, onClick: () => {} }] : items
  const scaled = exporter?.formats.find((f) => f.v === format)?.scaled
  const run = async () => {
    if (!exporter) return
    setBusy(true)
    await exporter.run(format, scaled ? scale : 1)
    setBusy(false)
    close()
  }
  return (
    <span ref={root} className="flex min-w-0 shrink">
      <button
        className={clsx('btn-ghost btn-sm h-full max-w-56 min-w-0 rounded-none', at && 'bg-control-on')}
        title="The card: import, export"
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          if (at) return close()
          setAt({ x: r.left, y: r.bottom + 4 })
        }}
      >
        <I className="size-3.5 shrink-0 text-fg-faint" />
        <span className="truncate font-medium text-fg">{name}</span>
        <ChevronDown className="size-3 shrink-0 text-fg-faint" />
      </button>
      {at && !exporting && (
        <div role="menu" className="menu fixed z-(--z-popover) min-w-48" style={{ left: at.x, top: at.y }}>
          <MenuItems items={all} pick={(it) => (it.label === 'Export…' ? setExporting(true) : (setAt(null), it.onClick()))} />
        </div>
      )}
      {/* Export… keeps it open, as the form. */}
      {at && exporting && exporter && (
        <div className="popover fixed z-(--z-popover) flex items-center gap-2" style={{ left: at.x, top: at.y }}>
          <Download className="size-4 shrink-0 text-fg-faint" />
          <label className="flex h-7 items-center gap-1 px-1 text-callout text-fg-muted">
            Format
            <select className="chip-select" value={format} onChange={(e) => setFormat(e.target.value)}>
              {exporter.formats.map((f) => (
                <option key={f.v} value={f.v}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          {scaled && (
            <label className="flex h-7 items-center gap-1 px-1 text-callout text-fg-muted">
              Scale
              <select className="chip-select" value={String(scale)} onChange={(e) => setScale(+e.target.value)}>
                {exporter.scales.map((k) => (
                  <option key={k} value={String(k)}>
                    {k}x
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="btn-primary" disabled={busy} onClick={() => void run()}>
            {busy ? 'Exporting…' : 'Export'}
          </button>
        </div>
      )}
    </span>
  )
}

/** The context bar of an open card: its menus joined in one strip, the tool on and its options, the tool's hint, then
 *  `trailing` (snapping) and Done at the right end. */
export function EditBar(p: {
  menus: ReactNode
  tool?: ReactNode
  hint?: string
  trailing?: ReactNode
  done: { label?: string; title: string; disabled?: boolean; onClick(): void }
  children?: ReactNode
}) {
  return (
    <>
      <span className="btn-group min-w-0">{p.menus}</span>
      <BarSep />
      {p.tool && <span className="shrink-0 text-fg-2">{p.tool}</span>}
      {p.children}
      {p.hint && <span className="min-w-0 truncate text-fg-faint">{p.hint}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-2">{p.trailing}</span>
      <button className="btn-primary btn-sm shrink-0" title={p.done.title} disabled={p.done.disabled} onClick={p.done.onClick}>
        {p.done.label ?? 'Done'}
      </button>
    </>
  )
}

/** A text button in a strip of the bar (.btn-group): a toggle when `on` is given (filled while on). */
export function StripButton({ on, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean }) {
  return <button type="button" aria-pressed={on} {...rest} className={clsx('btn-ghost btn-sm', on && 'bg-control-on text-fg hover:bg-control-on', className)} />
}

/** A label just before a strip or box in the bar (Pressure, Handles, Next shape). */
export const BarLabel = ({ children }: { children: ReactNode }) => <span className="shrink-0 text-fg-faint">{children}</span>

/** The Inspector's header in an edit mode: the card's name and the mode. */
export function EditHeader({ icon, name, mode }: { icon: Icon; name: string; mode: string }) {
  return (
    <PanelHeader icon={icon} iconClass="text-fg-muted">
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-body font-medium text-fg">{name}</div>
        <div className="text-caption text-fg-faint">{mode}</div>
      </div>
    </PanelHeader>
  )
}

/** The left sidebar in an edit mode: a Layers header (count, note, buttons for the selected layers), then the rows. */
export function EditLayers({ count, note, actions, children }: { count?: number; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line pr-2 pl-3 text-caption font-medium text-fg-2">
        Layers
        {count !== undefined && <span className="font-normal tabular-nums text-fg-ghost">{count}</span>}
        {note && <span className="font-normal text-fg-ghost">{note}</span>}
        <span className="ml-auto flex items-center">{actions}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">{children}</div>
    </div>
  )
}

export type DropAt = 'above' | 'below' | 'into' | null

/** One layer: a fold arrow when it has children, its name (double-click to rename), a badge, then lock and eye, which
 *  show on hover and stay while they are on. Drag handlers pass through; `drop` draws where a drop would go. */
export function LayerRow(p: {
  name: string
  depth?: number
  selected?: boolean
  hidden?: boolean
  locked?: boolean
  /** Has children: open or shut; undefined: none. */
  open?: boolean
  onFold?(): void
  badge?: ReactNode
  drop?: DropAt
  onRename?(name: string): void
  onToggleHidden(): void
  onToggleLock?(): void
} & Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style'>) {
  const { name, depth = 0, selected, hidden, locked, open, onFold, badge, drop, onRename, onToggleHidden, onToggleLock, ...rest } = p
  const [renaming, setRenaming] = useState(false)
  return (
    <div
      {...rest}
      draggable={!renaming && rest.draggable}
      onDoubleClick={() => onRename && setRenaming(true)}
      className={clsx(
        'group relative flex h-7 cursor-default items-center gap-1 pr-2 text-callout',
        selected ? 'bg-sel/15 text-fg' : 'text-fg-2 hover:bg-hover',
        drop === 'into' && 'ring-1 ring-inset ring-sel',
      )}
      style={{ paddingLeft: 8 + depth * 12 }}
    >
      {(drop === 'above' || drop === 'below') && <span className={clsx('pointer-events-none absolute inset-x-0 h-0.5 bg-sel', drop === 'above' ? 'top-0' : 'bottom-0')} />}
      <button
        className={clsx('grid size-4 shrink-0 place-items-center rounded-inner text-fg-faint hover:text-fg', open === undefined && 'invisible')}
        aria-label={open ? 'Fold' : 'Unfold'}
        onClick={(e) => (e.stopPropagation(), onFold?.())}
      >
        {open === false ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
      </button>
      {renaming ? (
        <input
          autoFocus
          defaultValue={name}
          className="field h-6 min-w-0 flex-1 px-1 py-0 text-callout"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setRenaming(false)
          }}
          onBlur={(e) => {
            if (!renaming) return
            setRenaming(false)
            const v = e.currentTarget.value.trim()
            if (v !== name) onRename?.(v)
          }}
        />
      ) : (
        <span className={clsx('min-w-0 flex-1 truncate', hidden && 'text-fg-faint')} title={onRename ? 'Double-click to rename' : undefined}>
          {name}
        </span>
      )}
      {badge}
      {onToggleLock && (
        <button
          className={clsx('btn-ghost btn-sm btn-icon', !locked && 'opacity-0 group-hover:opacity-100')}
          title={locked ? 'Unlock' : 'Lock: can’t be selected'}
          onClick={(e) => (e.stopPropagation(), onToggleLock())}
        >
          {locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
        </button>
      )}
      <button
        className={clsx('btn-ghost btn-sm btn-icon', !hidden && 'opacity-0 group-hover:opacity-100')}
        title={hidden ? 'Show' : 'Hide'}
        onClick={(e) => (e.stopPropagation(), onToggleHidden())}
      >
        {hidden ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
      </button>
    </div>
  )
}

/** Where a drag over a row would drop: above or below it, or into it (`into`: it takes children). */
export function dropAt(e: React.DragEvent<HTMLElement>, into = false): Exclude<DropAt, null> {
  const r = e.currentTarget.getBoundingClientRect()
  const t = (e.clientY - r.top) / r.height
  return into && t > 0.3 && t < 0.7 ? 'into' : t < 0.5 ? 'above' : 'below'
}

/** A sidebar's panel over the canvas while that sidebar is hidden: layers at the left (clear of the tool strip), the
 *  Inspector at the right, both as wide as their sidebar. */
export function EditFloat({ side, children }: { side: 'left' | 'right'; children: ReactNode }) {
  return (
    <div
      className={clsx('material-pop absolute top-3 z-(--z-ui) flex max-h-[calc(100%-24px)] flex-col overflow-hidden', side === 'left' ? 'left-14 w-60' : 'right-3 w-[280px]')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
}

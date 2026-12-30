/** A properties panel's grid (catalogue: Design panel), by proximity: fields that belong together share one box
 *  (Box: X | Y, W | H, Blur | Spread), a field that stands alone has its own (Prop, Choice); boxes are 4 px apart both
 *  ways and groups 8 px (Grid's `gap`). A label outside a box takes a 48 px column, so the boxes after it line up; one
 *  inside sits by its value. ItemRow lays out a paint (swatch | box | buttons) with its detail rows under the box.
 *  Buttons there are bordered (IconButton outline, .btn-outline, joined in a .btn-group). PlusMenu is a section
 *  header's + that adds one of several things. */
import { useState, type ComponentType, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import clsx from 'clsx'
import { IconButton, NumberField } from './ui'
import { usePopover } from './usePopover'

type Icon = ComponentType<{ className?: string }>

/** Two columns of cells, 4 px apart; `cols3` puts a 24 px button at the row's end (a ratio lock), and without it that
 *  room stays empty, so the columns start and end at the same x in every section. A grid after another in the same
 *  section is a new group: `gap` puts 8 px before it. */
export function Grid({ children, cols3, gap, className }: { children: ReactNode; cols3?: boolean; gap?: boolean; className?: string }) {
  return <div className={clsx('grid items-center gap-1', cols3 ? 'grid-cols-[1fr_1fr_24px]' : 'grid-cols-2 pr-7', gap && 'mt-2', className)}>{children}</div>
}

/** One item of a list (a fill, the stroke): its lead (a 24 px swatch), its box and its buttons on one row; `details`
 *  go under the box, in the same column, with `detailTail` (a button) under the buttons. */
export function ItemRow({ lead, box, tail, details, detailTail }: { lead: ReactNode; box: ReactNode; tail: ReactNode; details?: ReactNode; detailTail?: ReactNode }) {
  return (
    <div className="grid grid-cols-[24px_1fr_auto] items-center gap-1">
      {lead}
      {box}
      {tail}
      {details && (
        <>
          <span />
          <div className="flex min-w-0 flex-col gap-1">{details}</div>
          <span className="justify-self-end">{detailTail}</span>
        </>
      )}
    </div>
  )
}

/** A field's label: a word, a letter or an icon; inside its box by the value, or `outside` it in a 48 px column. */
export const PropLabel = ({ label, icon: I, outside }: { label?: ReactNode; icon?: Icon; outside?: boolean }) => (
  <span className={clsx('inline-flex shrink-0 items-center text-fg-faint', outside && 'w-12')}>{I ? <I className="size-3.5" /> : label}</span>
)

type NumProps = {
  label?: string
  icon?: Icon
  title?: string
  value: number | null
  min?: number
  max?: number
  step?: number
  unit?: string
  disabled?: boolean
  onChange: (v: number) => void
  onDone?: () => void
}

/** A box for fields that belong together, split by hairlines; `wide` spans both columns (a pair: X | Y). */
export const Box = ({ wide, className, children }: { wide?: boolean; className?: string; children: ReactNode }) => (
  <div className={clsx('field-box', wide && 'col-span-2', className)}>{children}</div>
)

/** A number inside a Box (drag the label or the value to scrub). null: mixed. `fixed`: as wide as its content. */
export function Num(p: NumProps & { fixed?: boolean }) {
  const { label, icon, fixed, ...rest } = p
  return <NumberField {...rest} boxed className={fixed ? 'shrink-0' : 'flex-1'} title={p.title ?? label} label={<PropLabel label={label} icon={icon} />} />
}

/** A choice inside a Box, its label inside before the select (a pair: Ends | Join). null: mixed. */
export function Pick(p: { label: string; title?: string; value: string | null; options: { v: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <label className="flex min-w-0 flex-1 items-center gap-1 pl-2 text-callout" title={p.title ?? p.label}>
      <span className="shrink-0 text-fg-faint">{p.label}</span>
      <select className="select-bare min-w-0 flex-1" value={p.value ?? ''} onChange={(e) => p.onChange(e.target.value)}>
        {p.value === null && <option value="">Mixed</option>}
        {p.options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** A number that stands alone: its own box in a cell. */
export function Prop(p: NumProps & { wide?: boolean }) {
  const { wide, ...rest } = p
  return (
    <Box wide={wide}>
      <Num {...rest} />
    </Box>
  )
}

/** One of a few in a cell: its label outside (none: the select fills the cell), then a boxed select. null: mixed. */
export function Choice(p: { label?: ReactNode; icon?: Icon; title?: string; value: string | null; options: { v: string; label: string }[]; wide?: boolean; onChange: (v: string) => void }) {
  return (
    <label className={clsx('flex h-6 min-w-0 items-center gap-1 text-callout', p.wide && 'col-span-2')} title={p.title}>
      {(p.label || p.icon) && <PropLabel outside label={p.label} icon={p.icon} />}
      <select className="select-box flex-1" value={p.value ?? ''} onChange={(e) => p.onChange(e.target.value)}>
        {p.value === null && <option value="">Mixed</option>}
        {p.options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** A cell with a label and anything after it (a colour, a toggle, buttons). */
export function PropRow({ label, icon, title, wide, children }: { label?: ReactNode; icon?: Icon; title?: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={clsx('flex h-6 min-w-0 items-center gap-1 text-callout', wide && 'col-span-2')} title={title}>
      <PropLabel outside label={label} icon={icon} />
      {children}
    </div>
  )
}

/** A section header's +: adds the one thing there is, or opens a menu of what can be added. */
export function PlusMenu({ label, items, onAdd }: { label: string; items?: { v: string; label: string }[]; onAdd: (v: string) => void }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const root = usePopover<HTMLSpanElement>(!!at, () => setAt(null))
  return (
    <span ref={root} className="shrink-0">
      <span
        onClick={(e) => {
          if (!items) return onAdd('')
          const r = e.currentTarget.getBoundingClientRect()
          setAt(at ? null : { x: r.right, y: r.bottom + 4 })
        }}
      >
        <IconButton size="sm" icon={Plus} label={label} on={!!at} outline />
      </span>
      {at && items && (
        <div role="menu" className="menu fixed z-(--z-popover) min-w-40 -translate-x-full" style={{ left: at.x, top: at.y }}>
          {items.map((it) => (
            <button
              key={it.v}
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setAt(null)
                onAdd(it.v)
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}

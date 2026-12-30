/** Icon buttons and a segmented control: the shared buttons for tool strips, panels and bars. An "on" button is a grey
 *  fill, never a colour (docs/ui-redesign.md §5). */
import type { ComponentType, ReactNode } from 'react'
import clsx from 'clsx'

type Icon = ComponentType<{ className?: string }>

/** A square icon button: 32 px in tool strips ("tool"), 28 px in panels and bars ("md"), 24 px in rows ("sm"). The
 *  label is its name and tooltip. `outline`: bordered, for property panels (or join several in a .btn-group). */
export function IconButton(props: { icon: Icon; label: string; on?: boolean; size?: 'tool' | 'md' | 'sm'; outline?: boolean; disabled?: boolean; className?: string; onClick?: () => void }) {
  const { icon: I, label, on, size = 'md', outline, disabled, className, onClick } = props
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        'grid shrink-0 place-items-center rounded-btn transition disabled:pointer-events-none disabled:opacity-40',
        size === 'tool' ? 'size-8' : size === 'md' ? 'size-7' : 'size-6',
        on ? 'bg-control-on text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg active:bg-press',
        outline && 'border border-line-strong',
        className,
      )}
    >
      <I className={size === 'sm' ? 'size-3.5' : 'size-4'} />
    </button>
  )
}

export interface SegOption<T extends string> {
  value: T
  label?: ReactNode
  icon?: Icon
  title?: string
}

/** One choice out of a few, as a row of joined buttons. */
export function Segmented<T extends string>(props: { options: SegOption<T>[]; value: T | null; onChange: (v: T) => void; size?: 'md' | 'sm'; className?: string }) {
  const { options, value, onChange, size = 'sm', className } = props
  return (
    <div role="radiogroup" className={clsx('flex gap-0.5 rounded-btn bg-control p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={clsx(
            'flex flex-1 items-center justify-center gap-1 rounded-inner px-2 transition',
            size === 'md' ? 'h-6 text-callout' : 'h-5 text-caption',
            value === o.value ? 'bg-control-on text-fg shadow-bar' : 'text-fg-muted hover:text-fg',
          )}
        >
          {o.icon && <o.icon className="size-3.5" />}
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A two-state text button, for on/off options in panels (Size / Opacity pressure, Bold…). */
export function Toggle(props: { on: boolean; title?: string; children: ReactNode; className?: string; onChange: (on: boolean) => void }) {
  const { on, title, children, className, onChange } = props
  return (
    <button
      type="button"
      title={title}
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={clsx('h-6 flex-1 rounded-btn px-2 text-caption transition', on ? 'bg-control-on text-fg' : 'bg-control text-fg-muted hover:bg-control-hover hover:text-fg active:bg-control-on', className)}
    >
      {children}
    </button>
  )
}

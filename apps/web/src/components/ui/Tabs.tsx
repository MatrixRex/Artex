/** A row of tabs for a panel: the on tab is a grey fill. Left / Right (and Home / End) move
 *  between tabs and pick them, as a tablist does. */
import type { ReactNode } from 'react'
import clsx from 'clsx'

export interface TabOption<T extends string> {
  value: T
  label: ReactNode
  title?: string
}

export function Tabs<T extends string>(props: { tabs: TabOption<T>[]; value: T; onChange: (v: T) => void; label?: string; className?: string }) {
  const { tabs, value, onChange, label, className } = props
  const key = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.value === value)
    const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (j === null) return
    e.preventDefault()
    e.stopPropagation()
    const t = tabs[(j + tabs.length) % tabs.length]
    onChange(t.value)
    e.currentTarget.querySelector<HTMLElement>(`[data-tab="${CSS.escape(t.value)}"]`)?.focus()
  }
  return (
    <div role="tablist" aria-label={label} className={clsx('flex h-8 items-center gap-1 border-b border-line px-2', className)} onKeyDown={key}>
      {tabs.map((t) => {
        const on = t.value === value
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            data-tab={t.value}
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            title={t.title}
            onClick={() => onChange(t.value)}
            className={clsx(
              'flex h-6 items-center gap-1 rounded-btn px-2 text-caption font-medium transition',
              on ? 'bg-control-on text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
            )}
          >
            {t.label}
          </button>
        )
      })}
    </div>
  )
}

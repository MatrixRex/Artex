import type { ComponentType, ReactNode } from 'react'
import clsx from 'clsx'

/** The Inspector's 40 px header row, the same in every mode: a kind icon, then the name and its buttons. */
export function PanelHeader({ icon: I, iconClass, children }: { icon: ComponentType<{ className?: string }>; iconClass?: string; children: ReactNode }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-2 pl-3">
      <I className={clsx('size-4 shrink-0', iconClass ?? 'text-fg-faint')} />
      {children}
    </div>
  )
}

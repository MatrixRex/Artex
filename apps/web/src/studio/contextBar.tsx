/** The context bar: one 32 px row under the top bar for the current tool's quick options, or the open card's tools
 *  (docs/ui-redesign.md §3.1). Studio renders the slot; the canvas puts its content in it with InContextBar. */
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'

const useSlot = create<{ el: HTMLElement | null }>(() => ({ el: null }))

export function ContextBarSlot() {
  return (
    <div
      ref={(el) => {
        if (useSlot.getState().el !== el) useSlot.setState({ el })
      }}
      className="flex h-8 shrink-0 items-center gap-2 overflow-x-auto border-b border-line bg-panel px-3 text-callout text-fg-muted [scrollbar-width:none]"
      onPointerDown={(e) => e.stopPropagation()}
    />
  )
}

export function InContextBar({ children }: { children: ReactNode }) {
  const el = useSlot((s) => s.el)
  return el ? createPortal(children, el) : null
}

/** A thin upright line between groups in the bar. */
export const BarSep = () => <span className="mx-1 h-4 w-px shrink-0 bg-line-strong" />

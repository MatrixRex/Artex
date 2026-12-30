/** Dialogs and full-screen editors own the keyboard while they are open: Esc closes the top one (wherever the focus
 *  is), focus moves into it, and board and studio keys do nothing (they check modalOpen()). Spread the returned props
 *  on the dialog's root. */
import { useEffect, useRef } from 'react'

const stack: number[] = []
let next = 1

/** A dialog is open: keys belong to it. */
export const modalOpen = () => stack.length > 0

export function useModal(onClose: () => void, opts: { esc?: boolean } = {}) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const esc = opts.esc !== false
  useEffect(() => {
    const id = next++
    stack.push(id)
    // Focus into the dialog unless something inside already took it (an autofocus field).
    if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id || e.key !== 'Escape' || !esc) return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    addEventListener('keydown', onKey, true)
    return () => {
      removeEventListener('keydown', onKey, true)
      stack.splice(stack.indexOf(id), 1)
    }
  }, [esc])
  return { ref, role: 'dialog', 'aria-modal': true, tabIndex: -1 } as const
}

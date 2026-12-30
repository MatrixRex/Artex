/** A popover closes on a press outside it and on Esc (the Esc goes no further: it doesn't also leave a vector card or
 *  clear the selection). Returns the ref for the element that holds the button and the popover. */
import { useEffect, useRef, type RefObject } from 'react'

/** `portal`: a popover rendered elsewhere (into the body, out of a blurred panel that would trap `fixed`) counts as inside. */
export function usePopover<T extends HTMLElement = HTMLDivElement>(open: boolean, close: () => void, portal?: RefObject<HTMLElement | null>) {
  const root = useRef<T>(null)
  const done = useRef(close)
  done.current = close
  useEffect(() => {
    if (!open) return
    const inside = (n: Node) => !!root.current?.contains(n) || !!portal?.current?.contains(n)
    const onDown = (e: PointerEvent) => !inside(e.target as Node) && done.current()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      done.current()
    }
    addEventListener('pointerdown', onDown, true)
    addEventListener('keydown', onKey, true)
    return () => {
      removeEventListener('pointerdown', onDown, true)
      removeEventListener('keydown', onKey, true)
    }
  }, [open])
  return root
}

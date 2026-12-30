/** Undo/redo for the Leafer board (tldraw had its own). A step records the state of the elements it touched before and
 *  after: their parent, place among siblings and attributes (marks and vector paths: their whole JSON; cards and
 *  frames: position and size). Undoing puts the "before" state back and tells the sync what changed, so it saves it like any other edit.
 *  Changes that arrive from the server are not steps. */
import type { Group, IUI } from 'leafer-editor'
import { isMark } from './marks'

export interface State {
  el: IUI
  parent: IUI | null
  index: number
  props: Record<string, unknown>
}

/** A step that puts itself back (paint: the tiles a stroke touched, a layer added or moved; paint/undo.ts). */
export interface CustomStep {
  undo(): void
  redo(): void
  /** Let go of what it holds (it fell off the end of the stack, or was forgotten). */
  dispose?(): void
}

type Step = { before: State[]; after: State[] } | { custom: CustomStep }

/** What the sync needs to hear after an undo or redo: the elements, and every parent they had before or have now. */
export type Touched = (els: IUI[], parents: IUI[]) => void

const geometry = (el: IUI) => ({ x: el.x, y: el.y, width: el.width, height: el.height, scaleX: el.scaleX, scaleY: el.scaleY, rotation: el.rotation })

function capture(els: IUI[]): State[] {
  return els.map((el) => {
    const parent = el.parent ?? null
    let props: Record<string, unknown>
    if (isMark(el) || el.data?.vector) {
      const { tag: _t, id: _i, children: _c, ...rest } = el.toJSON() as Record<string, unknown>
      props = rest
    } else props = { ...geometry(el), ...(el.name !== undefined ? { name: el.name } : {}) }
    return { el, parent, index: parent ? parent.children.indexOf(el) : -1, props }
  })
}

function apply(states: State[]) {
  for (const s of states) {
    if (!s.parent) {
      s.el.remove()
      continue
    }
    // A new parent, or (vector items) a new place among the same siblings: a layer moved up or down.
    if (s.el.parent !== s.parent || (s.el.data?.vector && s.index >= 0 && s.parent.children?.indexOf(s.el) !== s.index)) {
      s.el.remove()
      const parent = s.parent as unknown as Group
      parent.addAt(s.el, Math.min(s.index, parent.children.length))
    }
    s.el.set(s.props as never)
  }
}

export class History {
  private undos: Step[] = []
  private redos: Step[] = []
  /** Elements captured when a gesture (drag, resize) began. */
  private pending: State[] | null = null

  constructor(private touched: Touched) {}

  /** Record a change made by `run` to `els` (include every element it adds, removes or moves). */
  record<T>(els: IUI[], run: () => T): T {
    const before = capture(els)
    const out = run()
    this.push(before, capture(els))
    return out
  }

  /** The state of some elements now, to record as one step later with commit() (a gesture of its own, such as a drag
   *  in the vector point editor). */
  snapshot(els: IUI[]): State[] {
    return capture(els)
  }

  commit(before: State[]) {
    this.push(before, capture(before.map((s) => s.el)))
  }

  /** Drop every step that touches one of these elements (a vector card's paths once it is closed). */
  forget(gone: (el: IUI) => boolean) {
    const keep = (s: Step) => 'custom' in s || (!s.before.some((x) => gone(x.el)) && !s.after.some((x) => gone(x.el)))
    this.undos = this.undos.filter(keep)
    this.redos = this.redos.filter(keep)
  }

  /** Add a step that undoes and redoes itself. */
  pushCustom(custom: CustomStep) {
    this.undos.push({ custom })
    this.trim()
    for (const s of this.redos) if ('custom' in s) s.custom.dispose?.()
    this.redos = []
  }

  /** The last undo step if it is this kind of custom step (to merge a run of slider changes into one). */
  lastCustom(): CustomStep | null {
    const s = this.undos.at(-1)
    return s && 'custom' in s ? s.custom : null
  }

  /** Drop the custom steps `gone` picks (their card or layer is gone). */
  forgetCustom(gone: (s: CustomStep) => boolean) {
    const keep = (s: Step) => {
      if (!('custom' in s) || !gone(s.custom)) return true
      s.custom.dispose?.()
      return false
    }
    this.undos = this.undos.filter(keep)
    this.redos = this.redos.filter(keep)
  }

  private trim() {
    while (this.undos.length > 200) {
      const s = this.undos.shift()!
      if ('custom' in s) s.custom.dispose?.()
    }
  }

  /** Before a gesture on the selection; end it with endGesture(). */
  beginGesture(els: IUI[]) {
    this.pending = capture(els)
  }

  endGesture() {
    if (!this.pending) return
    const before = this.pending
    this.pending = null
    this.push(before, capture(before.map((s) => s.el)))
  }

  private push(before: State[], after: State[]) {
    // Attributes only one side has (JSON leaves out unset ones) are unset on the other, so undo and redo put them back.
    before.forEach((b, i) => {
      const a = after[i]
      if (!a) return
      for (const k in a.props) if (!(k in b.props)) b.props[k] = undefined
      for (const k in b.props) if (!(k in a.props)) a.props[k] = undefined
    })
    const same = before.every((b, i) => b.parent === after[i].parent && b.index === after[i].index && JSON.stringify(b.props) === JSON.stringify(after[i].props))
    if (same) return
    this.undos.push({ before, after })
    this.trim()
    for (const fn of this.stepListeners) fn()
    for (const s of this.redos) if ('custom' in s) s.custom.dispose?.()
    this.redos = []
  }

  undo() {
    const step = this.undos.pop()
    if (!step) return
    this.redos.push(step)
    if ('custom' in step) return step.custom.undo()
    apply(step.before)
    this.notify(step)
  }

  redo() {
    const step = this.redos.pop()
    if (!step) return
    this.undos.push(step)
    if ('custom' in step) return step.custom.redo()
    apply(step.after)
    this.notify(step)
  }

  private listeners = new Set<() => void>()
  private stepListeners = new Set<() => void>()

  /** Called after every new step is recorded (vector items made by it get their names). */
  onStep(fn: () => void) {
    this.stepListeners.add(fn)
    return () => void this.stepListeners.delete(fn)
  }

  /** Called after every undo and redo (vector boolean groups work their result out again). */
  listen(fn: () => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private notify(step: { before: State[]; after: State[] }) {
    const parents = [...step.before, ...step.after].map((s) => s.parent).filter((p): p is IUI => !!p)
    this.touched(step.before.map((s) => s.el), [...new Set(parents)])
    for (const fn of this.listeners) fn()
  }
}

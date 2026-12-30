/** Undo for painting (docs/leafer-migration.md, phase 3, step 3), as steps in the board's own history (history.ts), so
 *  Ctrl+Z goes back through strokes, marks and moves in the order they were made.
 *  - A stroke (or fill) keeps the 256² tiles it touched, before and after. Tiles take memory, so the oldest paint steps
 *    are let go past 512 MB.
 *  - A layer added, removed, moved or changed (name, opacity, blend mode, visibility) keeps the card's list of layers
 *    and their properties before and after; a removed layer's pixels live on in the step. A run of changes to the same
 *    property (an opacity slider being dragged) is one step.
 *  Steps of a card go when its layers are replaced (another version shown, or loaded from another window). */
import type { CustomStep, History } from '../history'
import type { CardPaint, Layer, PaintLayers } from './layers'
import type { Painter, TileChange } from './painter'

const BUDGET = 512 * 1024 * 1024
const MERGE_MS = 1500

interface Shape {
  order: Layer[]
  props: Map<Layer, Pick<Layer, 'name' | 'opacity' | 'blend' | 'visible'>>
  active: string | null
}

const shape = (cp: CardPaint): Shape => ({
  order: [...cp.layers],
  props: new Map(cp.layers.map((l) => [l, { name: l.name, opacity: l.opacity, blend: l.blend, visible: l.visible }])),
  active: cp.active,
})

interface PaintStep extends CustomStep {
  cp: CardPaint
  bytes: number
  /** Structure steps: what they merge with, and when they were last changed. */
  merge?: { key: string; at: number; after: (s: Shape) => void }
}

export class PaintUndo {
  private bytes = 0
  private steps: PaintStep[] = []

  constructor(
    private history: History,
    private layers: PaintLayers,
    private painter: Painter,
  ) {}

  private push(step: PaintStep) {
    const dispose = step.dispose
    step.dispose = () => {
      dispose?.()
      this.bytes -= step.bytes
      this.steps = this.steps.filter((s) => s !== step)
    }
    this.steps.push(step)
    this.bytes += step.bytes
    this.history.pushCustom(step)
    // Over the budget: the oldest paint steps go.
    while (this.bytes > BUDGET && this.steps.length > 1) {
      const old = this.steps[0]
      this.history.forgetCustom((s) => s === old)
    }
  }

  /** A stroke or fill changed these tiles of a layer. */
  pixels(cp: CardPaint, layer: Layer, change: TileChange) {
    const bytes = change.before.reduce((a, t) => a + t.data.byteLength * 2, 0)
    const put = (tiles: TileChange['before']) => {
      if (!cp.layers.includes(layer)) return
      this.painter.restore(cp, layer, tiles)
      this.layers.touch(cp, layer)
    }
    this.push({ cp, bytes, undo: () => put(change.before), redo: () => put(change.after) })
  }

  /** Record a change to the card's layers made by `run`. With `merge`, a change right after another with the same key
   *  joins its step. */
  structure<T>(cp: CardPaint, run: () => T, merge?: string): T {
    const last = this.history.lastCustom() as PaintStep | null
    if (merge && last?.cp === cp && last.merge?.key === merge && Date.now() - last.merge.at < MERGE_MS) {
      const out = run()
      last.merge.after(shape(cp))
      last.merge.at = Date.now()
      return out
    }
    const before = shape(cp)
    const out = run()
    let after = shape(cp)
    const same = after.active === before.active && after.order.length === before.order.length && after.order.every((l, i) => l === before.order[i] && JSON.stringify(after.props.get(l)) === JSON.stringify(before.props.get(l)))
    if (same) return out
    const put = (s: Shape) => {
      if (this.layers.cards.get(cp.stack) !== cp) return
      for (const l of cp.layers) if (!s.order.includes(l)) this.painter.invalidate(cp, l)
      cp.layers = [...s.order]
      for (const l of cp.layers) {
        Object.assign(l, s.props.get(l))
        cp.style(l)
      }
      cp.active = s.active
      cp.arrange()
      this.layers.touch(cp)
    }
    this.push({
      cp, bytes: 0, undo: () => put(before), redo: () => put(after),
      merge: merge ? { key: merge, at: Date.now(), after: (s) => (after = s) } : undefined,
    })
    return out
  }

  /** The card's layers were replaced: its steps can no longer be put back. */
  forget(cp: CardPaint) {
    this.history.forgetCustom((s) => (s as PaintStep).cp === cp)
  }
}

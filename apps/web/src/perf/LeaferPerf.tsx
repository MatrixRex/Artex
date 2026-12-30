// Phase 0 meter on the real Leafer canvas (?canvas=leafer&perf): the same HUD and Auto runs as the tldraw app, so a
// re-run measures the board that ships (card element with picture tiers) rather than the spike.
import { useEffect, useMemo } from 'react'
import { useStudio } from '../studio/store'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import { CardElement } from '../leafer/card'
import { pictureStats } from '../leafer/pictures'
import { meter, milestoneWhen } from './meter'
import { PerfHud } from './PerfHud'
import type { Driver } from './auto'

function leaferDriver(): Driver | undefined {
  const m = mountedLeafer
  if (!m) return
  const { app, sync } = m
  const list = () => (boardOrder().map((id) => sync.cards.get(id)).filter(Boolean) as CardElement[])
  const layer = () => app.tree.zoomLayer
  return {
    canvas: 'Leafer',
    n: () => sync.cards.size,
    view: () => ({ w: app.tree.canvas.bounds.width, h: app.tree.canvas.bounds.height }),
    fit: () => {
      app.tree.zoom('fit', { padding: 40 })
      const l = layer()
      const s = l.scaleX ?? 1
      if (s >= 0.05) return
      const { width: w, height: h } = app.tree.canvas.bounds
      const px = (w / 2 - (l.x ?? 0)) / s
      const py = (h / 2 - (l.y ?? 0)) / s
      l.set({ scaleX: 0.05, scaleY: 0.05, x: w / 2 - px * 0.05, y: h / 2 - py * 0.05 })
    },
    zoom: () => layer().scaleX ?? 1,
    pan: (dx, dy) => layer().move(dx, dy),
    zoomAt: (z, cx, cy) => {
      const l = layer()
      const s = l.scaleX ?? 1
      const px = (cx - (l.x ?? 0)) / s
      const py = (cy - (l.y ?? 0)) / s
      l.set({ scaleX: z, scaleY: z, x: cx - px * z, y: cy - py * z })
    },
    selectCard: (i) => {
      const c = list()[i]
      if (!c) return null
      app.editor.select(c)
      return { x: c.x ?? 0, y: c.y ?? 0 }
    },
    moveCardTo: (i, x, y) => list()[i]?.set({ x, y }),
    selectRange: (from, count) => app.editor.select(list().slice(from, from + count)),
    moveSelection: (dx, dy) => {
      for (const u of app.editor.list) u.set({ x: (u.x ?? 0) + dx, y: (u.y ?? 0) + dy })
    },
    clearSelection: () => app.editor.cancel(),
  }
}

/** Cards in board order (the same order the tldraw driver uses). */
const boardOrder = () => (useStudio.getState().board?.stacks ?? []).map((s) => s.id)

function visibleStats() {
  const m = mountedLeafer
  if (!m) return { visible: 0 }
  const view = m.app.tree.canvas.bounds
  let visible = 0
  for (const c of m.sync.cards.values()) {
    const b = c.worldBoxBounds
    if (b.x < view.width && b.y < view.height && b.x + b.width > 0 && b.y + b.height > 0) visible++
  }
  return { visible }
}

export function LeaferPerf() {
  const view = useStudio((s) => s.view)
  const n = useStudio((s) => s.board?.stacks.length ?? 0)
  const driver = useMemo(() => (view ? leaferDriver() : undefined), [view])
  useEffect(() => {
    if (!n) return
    meter.milestone('board')
    requestAnimationFrame(() => requestAnimationFrame(() => meter.milestone('rendered')))
    // Pictures load in tiers; "images" here means the canvas went quiet (no picture requests for a second).
    let last = performance.now()
    const obs = new PerformanceObserver((l) => l.getEntries().some((e) => e.name.includes('/file?')) && (last = performance.now()))
    obs.observe({ type: 'resource', buffered: false })
    milestoneWhen('images', () => performance.now() - last > 1000 && (obs.disconnect(), true))
  }, [n > 0])
  return <PerfHud canvas="Leafer (app)" n={n} driver={driver} stats={() => `visible ${visibleStats().visible} · pics ${Math.round(pictureStats().bytes / (1024 * 1024))} MB`} />
}

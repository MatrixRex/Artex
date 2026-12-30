/** "Back to content" (as tldraw had): shown while the board has things on it but none are on screen; a press zooms to
 *  fit them (Shift+1). */
import { useEffect, useState } from 'react'
import type { App } from 'leafer-editor'
import { LocateFixed } from 'lucide-react'
import { afterRender } from './afterRender'

export function BackToContent({ app }: { app: App }) {
  const [lost, setLost] = useState(false)

  useEffect(() => {
    const measure = () => {
      const view = app.tree.canvas.bounds
      const kids = app.tree.children
      const seen = kids.some((u) => {
        const b = u.worldRenderBounds
        return b.x < view.width && b.y < view.height && b.x + b.width > 0 && b.y + b.height > 0
      })
      setLost(kids.length > 0 && !seen)
    }
    return afterRender(app, measure)
  }, [app])

  if (!lost) return null
  return (
    <button
      className="absolute left-1/2 top-3 z-(--z-ui) flex -translate-x-1/2 items-center gap-1.5 material-bar h-7 rounded-full px-3 text-callout font-medium text-fg-2 transition hover:bg-control hover:text-fg active:bg-control-hover"
      title="Zoom to fit the board (Shift+1)"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => app.tree.zoom('fit', { padding: 60 }, false, 0.25 as never)}
    >
      <LocateFixed className="size-3.5" /> Back to content
    </button>
  )
}

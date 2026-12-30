/** Frame names above frames on the Leafer board, at a fixed size on screen (as in tldraw): click selects the frame,
 *  double-click renames it (one undo step). */
import { useEffect, useState } from 'react'
import { Folder, FolderOpen } from 'lucide-react'
import type { App } from 'leafer-editor'
import type { LeaferSync } from './sync'
import { afterRender } from './afterRender'

interface Title {
  id: string
  name: string
  collapsed: boolean
  x: number
  y: number
  w: number
}

export function FrameTitles({ app, sync }: { app: App; sync: LeaferSync }) {
  const [titles, setTitles] = useState<Title[]>([])
  const [editing, setEditing] = useState<string | null>(null)

  useEffect(() => {
    const measure = () => {
      const view = app.tree.canvas.bounds
      const out: Title[] = []
      for (const [id, f] of sync.frames) {
        const b = f.worldBoxBounds
        if (b.x > view.width || b.y - 24 > view.height || b.x + b.width < 0 || b.y < -24) continue
        out.push({ id, name: f.name ?? '', collapsed: !!f.data?.collapsed, x: b.x, y: b.y, w: b.width })
      }
      setTitles(out)
    }
    return afterRender(app, measure)
  }, [app, sync])

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {titles.map((t) =>
        editing === t.id ? (
          <input
            key={t.id}
            autoFocus
            defaultValue={t.name}
            className="pointer-events-auto absolute rounded-inner border border-sel bg-raised px-1 text-callout font-semibold text-fg outline-none"
            style={{ left: t.x, top: t.y - 24, width: Math.max(120, Math.min(t.w, 320)) }}
            onBlur={(e) => {
              const f = sync.frames.get(t.id)
              const name = e.currentTarget.value.trim()
              if (f && name !== (f.name ?? '')) sync.renameFrame(f, name)
              setEditing(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              else if (e.key === 'Escape') setEditing(null)
              e.stopPropagation()
            }}
          />
        ) : (
          <div
            key={t.id}
            className="pointer-events-auto absolute flex items-center gap-1"
            style={{ left: t.x, top: t.y - 22, maxWidth: Math.max(80, t.w) }}
          >
            <button
              className="flex size-5 shrink-0 items-center justify-center rounded-xs text-fg-muted hover:bg-control hover:text-fg"
              title={t.collapsed ? 'Expand folder (double-click folder)' : 'Collapse to folder (releases image RAM)'}
              onClick={(e) => {
                e.stopPropagation()
                const f = sync.frames.get(t.id)
                if (f) sync.toggleFolder(f)
              }}
            >
              {t.collapsed ? <Folder className="size-3.5" /> : <FolderOpen className="size-3.5" />}
            </button>
            <button
              className="min-w-0 truncate text-left text-callout font-semibold text-fg-muted hover:text-fg"
              title="Click to select, double-click to rename"
              onClick={() => {
                const f = sync.frames.get(t.id)
                if (f) app.editor.select(f)
              }}
              onDoubleClick={() => setEditing(t.id)}
            >
              {t.name || (t.collapsed ? 'Pictures' : 'Frame')}
            </button>
          </div>
        ),
      )}
    </div>
  )
}

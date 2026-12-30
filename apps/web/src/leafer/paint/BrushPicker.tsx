/** The brush library (docs/brush-engine.md; catalogue: Brush library), from the bar's brush button: the sets at the
 *  left, the set's brushes at the right with their strokes drawn, and Import… for Procreate and Photoshop brush files
 *  (also dropped on it). The brush picked is the current tool's. A row's buttons edit it in Brush Studio, duplicate
 *  it, reset a changed built-in, or delete one of yours. */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Copy, Plus, RotateCcw, SlidersHorizontal, Trash2, Upload } from 'lucide-react'
import clsx from 'clsx'
import { IconButton } from '../../components/ui'
import { usePopover } from '../../components/usePopover'
import { studio } from '../../studio/store'
import { CANVAS } from '../../lib/palette'
import type { Brush } from './brush'
import { deleteBrushes, isBuiltin, listBrushes, listSets, loadBrushes, newBrushId, OWN_STYLE, saveBrushes, useBrushLib } from './brushLibrary'
import { BRUSH_FILES, importBrushFiles } from './import'
import { strokePreview } from './pad'
import { pickBrush, useBrush, usePaint } from './state'
import { openBrushStudio } from './BrushStudio'

const PREVIEW_W = 160
const PREVIEW_H = 36

/** A brush's stroke, drawn by the engine (the page keeps it once drawn). */
export function StrokeImage({ brush, className }: { brush: Brush; className?: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    strokePreview({ ...brush, color: CANVAS.fg }, PREVIEW_W * 2, PREVIEW_H * 2).then(
      (s) => live && setSrc(s),
      () => live && setSrc(null),
    )
    return () => {
      live = false
    }
  }, [brush])
  return src ? <img src={src} alt="" draggable={false} className={clsx('h-9 w-40 shrink-0 object-contain', className)} /> : <span className={clsx('h-9 w-40 shrink-0', className)} />
}

/** The bar's brush button: the current tool's brush by name; opens the library. */
export function BrushButton() {
  const b = useBrush()
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const root = usePopover<HTMLSpanElement>(!!at, () => setAt(null))
  useEffect(() => void loadBrushes(), [])
  return (
    <span ref={root} className="shrink-0">
      <button
        className="select-box inline-flex w-auto max-w-40 items-center gap-1 px-2"
        title="The brush: pick another, import, or edit it"
        aria-haspopup="dialog"
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setAt(at ? null : { x: r.left, y: r.bottom + 4 })
        }}
      >
        <span className="truncate">{b.name}</span> <ChevronDown className="size-3 shrink-0 text-fg-faint" />
      </button>
      {at && <Library at={at} current={b.id} onClose={() => setAt(null)} />}
    </span>
  )
}

function Library({ at, current, onClose }: { at: { x: number; y: number }; current: string; onClose: () => void }) {
  const saved = useBrushLib((s) => s.saved)
  const brushes = listBrushes(saved)
  const sets = listSets(brushes)
  const [set, setSet] = useState(() => brushes.find((x) => x.id === current)?.set ?? sets[0])
  const [busy, setBusy] = useState(false)
  const [drop, setDrop] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const shown = brushes.filter((x) => x.set === set)
  const own = !brushes.some((x) => x.set === set && isBuiltin(x.id))

  const run = async (files: File[]) => {
    if (!files.length) return
    setBusy(true)
    try {
      const r = await importBrushFiles(files)
      if (r.added.length) setSet(r.added[0].set)
      if (r.failed.length) studio.set({ error: r.failed.map((f) => `${f.file}: ${f.error}`).join('\n') })
    } finally {
      setBusy(false)
    }
  }

  const duplicate = async (x: Brush) => {
    const copy: Brush = { ...x, id: newBrushId(), name: `${x.name} copy`, set: isBuiltin(x.id) ? 'My brushes' : x.set, changed: undefined }
    await saveBrushes([copy])
    setSet(copy.set)
    pickBrush(copy.id)
  }

  const make = async () => {
    const b: Brush = { ...OWN_STYLE, id: newBrushId(), name: 'New brush', set: own ? set : 'My brushes' }
    await saveBrushes([b])
    setSet(b.set)
    pickBrush(b.id)
    onClose()
    openBrushStudio(b.id)
  }

  const removeAll = async (list: Brush[]) => {
    const ids = new Set(list.map((x) => x.id))
    await deleteBrushes([...ids])
    // A tool that used one goes back to Soft.
    usePaint.setState((s) => ({ toolBrush: Object.fromEntries(Object.entries(s.toolBrush).map(([k, v]) => [k, ids.has(v) ? 'soft' : v])) as typeof s.toolBrush }))
  }
  const remove = (x: Brush) => removeAll([x])

  return (
    <div
      role="dialog"
      aria-label="Brush library"
      className={clsx('popover fixed z-(--z-popover) flex h-[420px] max-h-[calc(100vh-120px)] w-[520px] flex-row gap-0 p-0', drop && 'ring-2 ring-sel/60')}
      style={{ left: at.x, top: at.y }}
      onDragOver={(e) => {
        if (![...e.dataTransfer.items].some((i) => i.kind === 'file')) return
        e.preventDefault()
        setDrop(true)
      }}
      onDragLeave={() => setDrop(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrop(false)
        void run([...e.dataTransfer.files])
      }}
    >
      <div className="flex w-36 shrink-0 flex-col border-r border-line">
        <div className="px-3 pt-3 pb-2 t-title">Brushes</div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {sets.map((s) => (
            <button key={s} className={clsx('flex w-full items-center gap-2 py-1 pr-2 pl-3 text-left text-callout text-fg-2 hover:bg-hover', s === set && 'bg-sel/15 text-fg')} onClick={() => setSet(s)}>
              <span className="truncate">{s}</span>
            </button>
          ))}
        </div>
        <div className="border-t border-line p-1">
          <button className="btn-ghost btn-sm w-full justify-start" disabled={busy} title="Import Procreate (.brush, .brushset) or Photoshop (.abr) brushes; you can also drop the files here" onClick={() => file.current?.click()}>
            <Upload className="size-3" /> {busy ? 'Importing…' : 'Import…'}
          </button>
          <input
            ref={file}
            type="file"
            multiple
            accept={BRUSH_FILES}
            className="hidden"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])]
              e.target.value = ''
              void run(files)
            }}
          />
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-2 pl-3">
          <span className="min-w-0 flex-1 truncate text-body font-semibold text-fg">{set}</span>
          <IconButton size="sm" icon={Plus} label="New brush (opens Brush Studio)" onClick={() => void make()} />
          {own && <IconButton size="sm" icon={Trash2} label={`Delete the set ${set} and its brushes`} onClick={() => void removeAll(shown).then(() => setSet(sets[0]))} />}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {shown.map((x) => (
            <div
              key={x.id}
              className={clsx('group flex cursor-default items-center gap-2 py-1 pr-2 pl-3 hover:bg-hover', x.id === current && 'bg-sel/15')}
              onClick={() => {
                pickBrush(x.id)
                onClose()
              }}
              onDoubleClick={() => {
                onClose()
                openBrushStudio(x.id)
              }}
              title={x.notes?.length ? `Not carried over: ${x.notes.join('; ')}` : undefined}
            >
              <StrokeImage brush={x} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-callout text-fg">{x.name}</span>
                {(x.changed || x.source) && <span className="truncate text-caption text-fg-faint">{x.changed ? 'Changed' : x.source === 'procreate' ? 'From Procreate' : 'From Photoshop'}</span>}
              </span>
              <span className="hidden shrink-0 group-hover:flex" onClick={(e) => e.stopPropagation()}>
                <IconButton
                  size="sm"
                  icon={SlidersHorizontal}
                  label="Edit in Brush Studio"
                  onClick={() => {
                    onClose()
                    openBrushStudio(x.id)
                  }}
                />
                <IconButton size="sm" icon={Copy} label="Duplicate" onClick={() => void duplicate(x)} />
                {x.changed && <IconButton size="sm" icon={RotateCcw} label="Reset to how it comes" onClick={() => void deleteBrushes([x.id])} />}
                {!isBuiltin(x.id) && <IconButton size="sm" icon={Trash2} label="Delete" onClick={() => void remove(x)} />}
              </span>
            </div>
          ))}
          {!shown.length && <div className="px-3 py-2 text-body text-fg-faint">No brushes in this set.</div>}
        </div>
      </div>
    </div>
  )
}

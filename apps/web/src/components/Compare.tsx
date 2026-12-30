import { useState } from 'react'
import { Columns2, SplitSquareHorizontal, X } from 'lucide-react'
import clsx from 'clsx'
import { fileUrl } from '../lib/api'
import type { HistoryImage } from '../lib/types'
import { opLabel } from '../panels/Inspector'
import { useModal } from './useModal'
import { IconButton, Segmented } from './ui'

/** Compare two versions: a draggable split, or side by side. Click a thumbnail to set A, Shift+click for B. */
export function Compare({ history, a: a0, b: b0, onClose }: { history: HistoryImage[]; a: string; b: string; onClose: () => void }) {
  const modal = useModal(onClose)
  const [a, setA] = useState(a0)
  const [b, setB] = useState(b0)
  const [split, setSplit] = useState(50)
  const [mode, setMode] = useState<'slider' | 'side'>('slider')
  const A = history.find((h) => h.id === a)
  const B = history.find((h) => h.id === b)
  const n = (id: string) => history.findIndex((h) => h.id === id) + 1

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) flex bg-scrim/50 p-6" onKeyDown={(e) => (e.stopPropagation(), e.key === 'Escape' && onClose())} tabIndex={-1}>
      <div className="material-sheet flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <span className="text-title3 font-semibold text-fg">Compare</span>
          <span className="text-body text-fg-muted">
            <b className="font-semibold text-sel-fg">A</b> v{n(a)} {A && opLabel(A.op)} · <b className="font-semibold text-warn">B</b> v{n(b)} {B && opLabel(B.op)}
          </span>
          <Segmented
            className="ml-2"
            size="md"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'slider', icon: SplitSquareHorizontal, label: 'Slider' },
              { value: 'side', icon: Columns2, label: 'Side by side' },
            ]}
          />
          <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
        <div className="relative min-h-0 flex-1 p-4">
          {A && B && mode === 'slider' && (
            <div
              className="checker relative mx-auto h-full cursor-ew-resize select-none overflow-hidden rounded-pop"
              style={{ aspectRatio: `${A.w} / ${A.h}`, maxWidth: '100%' }}
              onPointerMove={(e) => {
                if (e.buttons !== 1 && e.pointerType === 'mouse') return
                const r = e.currentTarget.getBoundingClientRect()
                setSplit(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)))
              }}
              onPointerDown={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setSplit(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)))
              }}
            >
              <img src={fileUrl(A.file)} className="absolute inset-0 h-full w-full object-contain" draggable={false} />
              <img src={fileUrl(B.file)} className="absolute inset-0 h-full w-full object-contain" style={{ clipPath: `inset(0 0 0 ${split}%)` }} draggable={false} />
              <div className="absolute inset-y-0 w-0.5 bg-warn" style={{ left: `${split}%` }} />
              <span className="absolute left-2 top-2 rounded-inner bg-scrim/70 px-2 text-callout font-semibold text-sel-fg">A</span>
              <span className="absolute right-2 top-2 rounded-inner bg-scrim/70 px-2 text-callout font-semibold text-warn">B</span>
            </div>
          )}
          {A && B && mode === 'side' && (
            <div className="grid h-full grid-cols-2 gap-4">
              {[A, B].map((h, i) => (
                <div key={i} className="checker relative overflow-hidden rounded-pop">
                  <img src={fileUrl(h.file)} className="absolute inset-0 h-full w-full object-contain" />
                  <span className={clsx('absolute left-2 top-2 rounded-inner bg-scrim/70 px-2 text-callout font-semibold', i ? 'text-warn' : 'text-sel-fg')}>{i ? 'B' : 'A'}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex gap-2 overflow-x-auto border-t border-line px-4 py-3">
          {history.map((h, i) => (
            <button
              key={h.id}
              onClick={(e) => (e.shiftKey ? setB(h.id) : setA(h.id))}
              className={clsx('relative shrink-0 overflow-hidden rounded-field border-2 transition', h.id === a ? 'border-sel' : h.id === b ? 'border-warn' : 'border-line hover:border-line-strong')}
              title={`v${i + 1} ${opLabel(h.op)}: click = A, Shift+click = B`}
            >
              <img src={fileUrl(h.thumb)} className="checker size-16 object-contain" />
              <span className="absolute bottom-0 left-0 rounded-tr-xs bg-scrim/70 px-1 text-caption text-fg-2">{i + 1}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

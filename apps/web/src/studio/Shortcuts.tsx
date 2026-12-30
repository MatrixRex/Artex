import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../lib/api'
import { attempt, studio, togglePanel } from './store'
import { boardView } from './boardView'
import { focusPrompt, focusVariations } from './prompt'
import { modalOpen, useModal } from '../components/useModal'
import { TOOLS } from '../leafer/Controls'
import { CARD_TOOLS } from '../leafer/vector/cardTools'
import { PAINT_TOOLS } from '../leafer/paint/paintTools'

/** Every key the app handles, grouped by where it applies. The tool rows come from the same lists as the tool strips,
 *  so they can't drift from them. */
const toolRows = (list: { name: string; hint?: string; keys?: string; slot: string }[]) => list.flatMap((t) => (t.keys ? [{ keys: t.keys, what: `${t.name}${t.hint ? `: ${t.hint}` : ''} (${t.slot})` }] : []))

export const SHORTCUTS: { title: string; rows: { keys: string; what: string }[] }[] = [
  {
    title: 'Anywhere in a project',
    rows: [
      { keys: '?', what: 'This list' },
      { keys: 'Ctrl+K', what: 'Focus the prompt bar (hidden while you edit a card)' },
      { keys: 'Enter', what: 'Generate or edit (in the prompt bar; Shift+Enter for a new line)' },
      { keys: 'Ctrl+\\ / Ctrl+.', what: 'Hide or show the sidebar (Assets, Presets, History) / the Inspector' },
      { keys: 'Esc', what: 'Close a dialog or menu; in the prompt bar, give the keys back to the canvas' },
    ],
  },
  {
    title: 'Board',
    rows: [
      ...toolRows(TOOLS),
      { keys: 'Long press or ◢', what: 'A slot’s other tools (the slot keeps the last one used)' },
      { keys: 'Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y', what: 'Undo / redo' },
      { keys: 'Ctrl+S', what: 'Save a version (History tab)' },
      { keys: 'Ctrl+A', what: 'Select everything' },
      { keys: 'Ctrl+C, Ctrl+X, Ctrl+V', what: 'Copy, cut, paste: cards copy their image for other apps too, and paste into a prompt as references or on the board as a branch' },
      { keys: 'Ctrl+D', what: 'Duplicate (marks are copied, cards branched)' },
      { keys: 'Ctrl+P', what: 'Pack the selection tightly (drag the pack box to re-pack it)' },
      { keys: 'Delete', what: 'Remove the selection (undo with Ctrl+Z)' },
      { keys: 'Arrows / Shift+arrows', what: 'Nudge by 1 / 10' },
      { keys: 'F', what: 'Zoom to the selection (nothing selected: everything)' },
      { keys: 'Shift+1 / Shift+2 / Shift+0', what: 'Zoom to everything / to the selection / to 100%' },
      { keys: 'Ctrl+= / Ctrl+-', what: 'Zoom in / out' },
      { keys: 'Esc', what: 'Back to the select tool, then clear the selection' },
    ],
  },
  {
    title: 'Selected cards',
    rows: [
      { keys: 'Shift+A', what: 'Mark final / not final' },
      { keys: 'Shift+G', what: 'Variations: the prompt bar asks what should change (a color, a pose…)' },
      { keys: 'Shift+E', what: 'Type an edit for the card (focuses the prompt bar)' },
      { keys: 'Shift+R', what: 'Run the current version again' },
      { keys: 'Shift+X', what: 'Download as a zip' },
      { keys: 'Double-click', what: 'Open a vector card, or adjust the box of a card not drawn yet' },
    ],
  },
  {
    title: 'In an open vector card',
    rows: [
      ...toolRows(CARD_TOOLS),
      { keys: 'Enter', what: 'Edit the selected path’s points, or open the selected group' },
      { keys: 'Esc', what: 'Out of a group, back to select, then save and close the card' },
      { keys: 'Ctrl+G / Ctrl+Shift+G', what: 'Group / ungroup (also gives back booleans, repeats, text paths)' },
      { keys: 'Ctrl+Alt+U / S / I / X', what: 'Union / subtract / intersect / exclude' },
      { keys: 'Ctrl+E', what: 'Flatten (text: to outlines)' },
      { keys: 'Ctrl+Alt+O', what: 'Outline stroke' },
      { keys: 'Ctrl+Shift+O', what: 'Text to outlines' },
      { keys: 'Ctrl+Alt+M', what: 'Use as mask' },
      { keys: 'Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+D', what: 'Select all, copy, cut, paste, duplicate items' },
    ],
  },
  {
    title: 'Editing points',
    rows: [
      { keys: 'Q', what: 'Lasso select points' },
      { keys: 'K', what: 'Paint bucket: click an area of the path to fill or empty it' },
      { keys: 'Tab / Shift+Tab', what: 'Next / previous point' },
      { keys: 'Ctrl+A', what: 'Select every point' },
      { keys: 'Ctrl+J', what: 'Join two open ends, or close the path' },
      { keys: 'Arrows / Shift+arrows', what: 'Nudge points by 1 / 10' },
      { keys: 'Delete', what: 'Remove the selected points or segments (the path breaks there)' },
      { keys: 'Shift+Delete', what: 'Remove the selected points and heal the path' },
      { keys: 'Ctrl+click a point', what: 'Straight → mirrored → aligned → broken handles' },
      { keys: 'Enter / Esc', what: 'Done editing points' },
    ],
  },
  {
    title: 'Paint mode',
    rows: [
      { keys: 'B', what: 'On the board, with an image card selected: paint it (or click a card’s picture with Paint on)' },
      ...toolRows(PAINT_TOOLS),
      { keys: 'X', what: 'Swap the brush colour and the second colour' },
      { keys: '[ / ]', what: 'Smaller / bigger brush' },
      { keys: 'Alt+click', what: 'Clone and healing: pick the source' },
      { keys: 'Shift / Alt', what: 'Lasso: add to / take from the selection' },
      { keys: 'Esc', what: 'Done painting (the layers are saved as you paint)' },
    ],
  },
  {
    title: 'Crop',
    rows: [{ keys: 'Enter or Esc', what: 'Finish adjusting the crop' }],
  },
]

function typing(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (!t) return false
  if (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return true
  return !!boardView()?.isEditingText()
}

export function useShortcuts(onHelp: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modalOpen()) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        focusPrompt()
        return
      }
      // Ctrl+\ and Ctrl+. (Cmd on a Mac) show and hide the side panels.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.code === 'Backslash' || e.code === 'Period')) {
        e.preventDefault()
        togglePanel(e.code === 'Backslash' ? 'left' : 'right')
        return
      }
      // Ctrl+C on cards: remember them, so Ctrl+V in a prompt pastes them as references (tldraw still copies too).
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !typing(e) && !window.getSelection()?.toString()) {
        const ids = studio.get().selected
        if (ids.length) studio.set({ copied: { ids, at: Date.now() } })
        return
      }
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return
      const { selected, stacks } = studio.get()
      const sel = selected.map((id) => stacks[id]).filter(Boolean)
      const withImage = sel.filter((s) => s.image)
      let handled = true
      if (e.key === '?') onHelp()
      else if (e.shiftKey && e.code === 'KeyA' && sel.length) {
        const on = !sel.every((s) => s.final)
        attempt(() => api.patchBoard({ stacks: sel.map((s) => ({ id: s.id, final: on })) }), `${on ? 'Marked' : 'Unmarked'} ${plural(sel.length, 'card')} final`)
      } else if (e.shiftKey && e.code === 'KeyG' && withImage.length) focusVariations()
      else if (e.shiftKey && e.code === 'KeyE' && sel.length === 1) {
        focusPrompt()
      }
      else if (e.shiftKey && e.code === 'KeyR' && withImage.length === 1) attempt(() => api.rerun(withImage[0].id, withImage[0].image!.id), 'Running it again')
      else if (e.shiftKey && e.code === 'KeyX' && withImage.length) location.href = exportUrl(withImage.map((s) => s.id), 'zip')
      else handled = false
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  }, [onHelp])
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`

/** Download cards' pictures: a zip of the current versions (or all, or converted to a format), or a contact sheet. */
export function exportUrl(ids: string[], kind: 'zip' | 'sheet', all = false, format?: 'png' | 'webp' | 'jpg') {
  const project = new URLSearchParams(location.hash.slice(1)).get('p') ?? ''
  return `/api/p/${encodeURIComponent(project)}/download?stacks=${ids.map(encodeURIComponent).join(',')}&kind=${kind}${all ? '&all=1' : ''}${format ? `&format=${format}` : ''}`
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const modal = useModal(onClose)
  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50" onClick={onClose}>
      <div className="material-sheet w-[640px] max-w-[calc(100vw-2rem)] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center">
          <h2 className="text-title3 font-semibold text-fg">Shortcuts</h2>
          <button className="btn-ghost btn-icon ml-auto" onClick={onClose} aria-label="Close" title="Close (Esc)">
            <X className="size-4" />
          </button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto pr-1">
          {SHORTCUTS.map((g) => (
            <section key={g.title} className="mb-3">
              <h3 className="mb-1 text-caption font-medium text-fg-faint">{g.title}</h3>
              <table className="w-full text-body">
                <tbody>
                  {g.rows.map((r) => (
                    <tr key={r.keys + r.what} className="border-b border-line/70">
                      <td className="w-56 py-1 pr-4 align-top">
                        <kbd className="kbd py-0.5 text-fg-2">{r.keys}</kbd>
                      </td>
                      <td className="py-1 text-fg-2">{r.what}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

export function useHelp() {
  const [open, setOpen] = useState(false)
  return { open, show: () => setOpen(true), hide: () => setOpen(false) }
}

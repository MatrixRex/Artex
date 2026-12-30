/** Ctrl+C on one card puts its current image on the system clipboard as a PNG, so it pastes as an image in other apps.
 *
 * The image is written from the Ctrl+C key press; tldraw's own copy (a `copy` listener on the document, which would
 * overwrite the clipboard with shape data) is stopped for that press. Inside Artex the copy still works as before: the
 * copied card is remembered (studio.copied), so Ctrl+V in a prompt adds it as a reference and Ctrl+V on the canvas
 * branches it. Leaving the window forgets it, because the clipboard may then hold something else.
 */
import { fileUrl } from '../lib/api'
import type { BoardStack } from '../lib/types'
import { studio } from './store'

/** The image as a PNG blob (the clipboard only takes PNG). */
async function pngBlob(url: string) {
  const blob = await (await fetch(url)).blob()
  if (blob.type === 'image/png') return blob
  const bmp = await createImageBitmap(blob)
  const c = document.createElement('canvas')
  c.width = bmp.width
  c.height = bmp.height
  c.getContext('2d')!.drawImage(bmp, 0, 0)
  return new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('Could not encode the image'))), 'image/png'))
}

function typing() {
  const a = document.activeElement as HTMLElement | null
  if (a && (a.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName))) return true
  return !!window.getSelection()?.toString()
}

/** The one selected card, when it has an image. */
function singleCard() {
  const { selected, stacks } = studio.get()
  if (selected.length !== 1) return null
  const s = stacks[selected[0]]
  return s?.image ? s : null
}

/** Copy a card's current image to the system clipboard as a PNG, and remember the card (Ctrl+V in a prompt adds it
 *  as a reference, on the canvas it branches). Call it from a user action (a key press, a menu click). */
export function copyCardImage(s: BoardStack) {
  studio.set({ copied: { ids: [s.id], at: Date.now() } })
  // The promise keeps the write inside the user action (the clipboard needs one).
  return navigator.clipboard
    .write([new ClipboardItem({ 'image/png': pngBlob(fileUrl(s.image!.file)) })])
    .catch((err) => studio.set({ error: `Could not copy the image: ${(err as Error).message}` }))
}

export function installImageCopy() {
  let ownCopyUntil = 0
  addEventListener(
    'keydown',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'c' || typing()) return
      const s = singleCard()
      if (!s) return
      ownCopyUntil = Date.now() + 1000
      void copyCardImage(s)
    },
    true,
  )
  // The same key press's copy event: keep tldraw from replacing the image with its shape data. Text selected on the
  // page (a note, the Inspector) is copied by the browser as usual: tldraw would copy the selected cards instead.
  document.addEventListener(
    'copy',
    (e) => {
      if (window.getSelection()?.toString()) {
        e.stopImmediatePropagation()
        return
      }
      if (Date.now() > ownCopyUntil) return
      ownCopyUntil = 0
      e.preventDefault()
      e.stopImmediatePropagation()
    },
    true,
  )
  addEventListener('blur', () => studio.get().copied && studio.set({ copied: null }))
}

/** A paste of the card copied in this window, not an image from elsewhere. Getting another image onto the clipboard
 *  (or dragging a file in) means using another window first, which forgets the copied card (see the blur listener),
 *  so one image pasted while it is remembered is that card. (Its name and bytes do not tell: the system clipboard
 *  re-encodes it and tldraw renames pasted files.) */
export function pastingCopiedCard(files: File[]) {
  const copied = studio.get().copied
  return !!copied && files.length === 1 && files[0].type.startsWith('image/') && Date.now() - copied.at < 60 * 60_000
}

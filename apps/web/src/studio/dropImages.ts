/** Images dropped or pasted on the canvas (either canvas): new cards at the point, or, when the paste is the card
 *  copied in this window (Ctrl+C), a branch of that card. */
import { api } from '../lib/api'
import { fileToDataUrl } from '../lib/image'
import { pastingCopiedCard } from './copyImage'
import { studio } from './store'

/** `into`: an empty card dropped on (the first image becomes its content). */
export async function dropImageFiles(files: File[], at: { x: number; y: number }, into?: string) {
  const images = files.filter((f) => f.type.startsWith('image/'))
  if (!images.length) return
  if (pastingCopiedCard(images)) {
    const { copied, stacks } = studio.get()
    for (const id of copied!.ids) {
      const image = stacks[id]?.image?.id
      if (image) api.branch(id, image).catch((e) => studio.set({ error: e.message }))
    }
    return
  }
  try {
    await api.addImages(await Promise.all(images.map(async (f) => ({ data: await fileToDataUrl(f), name: f.name }))), at, into)
  } catch (e) {
    studio.set({ error: (e as Error).message })
  }
}

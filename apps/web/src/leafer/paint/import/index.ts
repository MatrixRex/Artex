/** Importing brush files into the library: Procreate (.brush, .brushset) and Photoshop (.abr). Each file's brushes
 *  go in a set of their own; their shape and grain images are put in the library, then the brushes are kept. */
import { BASE_STYLE, type Brush } from '../brush'
import { newBrushId, saveBrushes, uploadBrushFile } from '../brushLibrary'
import { importAbr } from './abr'
import { pngOf, type Imported } from './images'
import type { Gray } from '../brushImages'
import { importProcreate } from './procreate'

export const BRUSH_FILES = '.brush,.brushset,.abr'

export interface ImportResult {
  added: Brush[]
  /** Files that could not be read, with why. */
  failed: { file: string; error: string }[]
}

function parse(file: File): Promise<Imported> {
  if (/\.(brush|brushset)$/i.test(file.name)) return importProcreate(file)
  if (/\.abr$/i.test(file.name)) return importAbr(file)
  return Promise.reject(new Error(`${file.name} is not a Procreate or Photoshop brush file`))
}

export async function importBrushFiles(files: File[]): Promise<ImportResult> {
  const added: Brush[] = []
  const failed: ImportResult['failed'] = []
  for (const file of files) {
    try {
      const got = await parse(file)
      if (!got.brushes.length) throw new Error('No brushes in it')
      // Presets often share a tip or pattern: each image is kept once, a few at a time.
      const kept = new Map<Gray, Promise<string>>()
      const keep = (g: Gray) => {
        let p = kept.get(g)
        if (!p) kept.set(g, (p = pngOf(g).then(uploadBrushFile)))
        return p
      }
      const made: Brush[] = new Array(got.brushes.length)
      let next = 0
      const worker = async () => {
        while (next < got.brushes.length) {
          const i = next++
          const b = got.brushes[i]
          const shape = b.shape ? await keep(b.shape) : (b.style.shape ?? 'round')
          const grain = b.grain ? await keep(b.grain) : (b.style.grain ?? null)
          made[i] = { ...BASE_STYLE, ...b.style, shape, grain, id: newBrushId(), name: b.name, set: got.set, source: got.source, notes: b.notes.length ? b.notes : undefined }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      await saveBrushes(made)
      added.push(...made)
    } catch (e) {
      failed.push({ file: file.name, error: (e as Error).message })
    }
  }
  return { added, failed }
}

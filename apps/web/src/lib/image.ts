import { fileUrl } from './api'

// Images are fetched as blobs (works same-origin and from the dev server) so canvases never get tainted.
const cache = new Map<string, Promise<ImageBitmap>>()

export function loadBitmap(path: string, bust?: string | number): Promise<ImageBitmap> {
  const key = `${path}|${bust ?? ''}`
  let p = cache.get(key)
  if (!p) {
    p = fetch(fileUrl(path, bust)).then(async (r) => {
      if (!r.ok) throw new Error(`Could not load ${path}`)
      return createImageBitmap(await r.blob())
    })
    cache.set(key, p)
    p.catch(() => cache.delete(key))
  }
  return p
}

/** Flatten an image (onto white where transparent) with the artist's marks canvas on top. */
export async function compositeMarks(path: string, marks: HTMLCanvasElement): Promise<string> {
  const img = await loadBitmap(path)
  const c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(img, 0, 0)
  ctx.drawImage(marks, 0, 0, c.width, c.height)
  return c.toDataURL('image/png')
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

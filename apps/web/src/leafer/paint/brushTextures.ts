/** A brush's shape and grain on the GPU (brushImages.ts makes the images), kept for the last few brushes used. The
 *  board's painter and Brush Studio's pad share them (one engine). */
import type { Brush } from './brush'
import { alphaCanvas, grayImage, type Adjust } from './brushImages'
import type { Engine } from './gl'

const LIMIT = 24
const cache = new Map<string, Promise<WebGLTexture>>()

function get(e: Engine, key: string, make: () => Promise<WebGLTexture>) {
  let p = cache.get(key)
  if (p) {
    // Most recently used last.
    cache.delete(key)
    cache.set(key, p)
    return p
  }
  p = make()
  cache.set(key, p)
  p.catch(() => cache.delete(key))
  while (cache.size > LIMIT) {
    const [k, old] = cache.entries().next().value!
    cache.delete(k)
    void old.then((t) => e.dropTexture(t), () => {})
  }
  return p
}

/** The brush's shape image (null: the round shape, drawn by the shader). */
export function shapeTexture(e: Engine, b: Pick<Brush, 'shape' | 'shapeInvert'>): Promise<WebGLTexture | null> {
  if (b.shape === 'round') return Promise.resolve(null)
  return get(e, `shape|${b.shape}|${b.shapeInvert ? 1 : 0}`, async () => e.tipTexture(alphaCanvas(await grayImage('shape', b.shape), { invert: b.shapeInvert })))
}

/** The brush's grain, adjusted, repeating (null: none). */
export function grainTexture(e: Engine, b: Pick<Brush, 'grain' | 'grainInvert' | 'grainBrightness' | 'grainContrast'>): Promise<WebGLTexture | null> {
  const id = b.grain
  if (!id) return Promise.resolve(null)
  const a: Adjust = { invert: b.grainInvert, brightness: b.grainBrightness, contrast: b.grainContrast }
  return get(e, `grain|${id}|${a.invert ? 1 : 0}|${a.brightness}|${a.contrast}`, async () => e.tipTexture(alphaCanvas(await grayImage('grain', id), a), true))
}

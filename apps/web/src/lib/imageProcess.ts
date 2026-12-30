import type { ImageEffects } from './types'

/** CSS / Canvas2D filter string for a card's live image processing effects. */
export function imageEffectFilter(effects?: ImageEffects | null): string {
  const parts: string[] = []
  if (effects?.bw) parts.push('grayscale(1)')
  return parts.length ? parts.join(' ') : 'none'
}

/** Draw onto a 2D canvas with the card's live image processing effects applied. */
export function withImageEffects(ctx: CanvasRenderingContext2D, effects: ImageEffects | null | undefined, draw: () => void) {
  const filter = imageEffectFilter(effects)
  if (filter === 'none') return draw()
  ctx.save()
  ctx.filter = filter
  draw()
  ctx.restore()
}

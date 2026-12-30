/** Live, non-destructive image processing effects stored on a card and applied on render and export. */
export interface ImageEffects {
  /** Convert to black and white (grayscale). */
  bw?: boolean
}

export function hasImageEffects(effects?: ImageEffects | null): boolean {
  return !!effects?.bw
}

export function normalizeImageEffects(effects?: ImageEffects | null): ImageEffects | undefined {
  if (!effects) return undefined
  const out: ImageEffects = {}
  if (effects.bw) out.bw = true
  return hasImageEffects(out) ? out : undefined
}

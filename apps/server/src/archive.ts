/** The Archive: cards deleted from the board (hidden, with their versions) and pictures no card holds any more. They
 *  stay on disk until the Archive is cleared (purge in export.ts). Re-insert puts a card back where it was, or a loose
 *  picture on the board as a new card of its own. */
import { KINDS, type ArchiveItem, type CardKind } from '@studio/core'
import { boardImage } from './board.ts'
import { purgeCandidates } from './export.ts'
import { placeLoose, stackCardSize, versionCardSize } from './layout.ts'
import type { Project } from './project.ts'

export function archive(p: Project): { items: ArchiveItem[]; bytes: number } {
  const items: ArchiveItem[] = []
  const hidden = new Set<string>()
  for (const s of p.stacks({ hidden: true })) {
    if (!s.hidden) continue
    hidden.add(s.id)
    const versions = p.stackImages(s.id)
    const img = (s.active_image && p.image(s.active_image)) || versions.at(-1) || null
    items.push({
      id: s.id, type: 'card', kind: s.kind as CardKind, label: s.label, text: s.description, image: boardImage(img),
      versions: versions.length, deleted: s.data.deleted ?? s.created,
    })
  }
  const c = purgeCandidates(p)
  for (const id of c.images) {
    const img = p.image(id)
    // A deleted card's versions show as that card.
    if (!img || (img.stack && (hidden.has(img.stack) || p.stack(img.stack)))) continue
    items.push({ id, type: 'image', kind: kindOf(img.media?.type), label: '', text: img.prompt, image: boardImage(img), versions: 1, deleted: img.created })
  }
  items.sort((a, b) => b.deleted - a.deleted)
  return { items, bytes: c.bytes }
}

/** The kind that holds a picture's media (a plain picture: an image card). */
const kindOf = (media?: string) => (Object.keys(KINDS) as CardKind[]).find((k) => media && KINDS[k].media === media) ?? 'image'

/** Put archived cards and pictures back on the board; returns the cards they are now. */
export function reinsert(p: Project, ids: string[]) {
  const cards: string[] = []
  for (const id of ids) {
    const s = p.stack(id)
    if (s?.hidden) {
      p.updateStack(id, { hidden: false, data: { deleted: undefined } })
      if (s.x == null || s.y == null) placeLoose(p, [{ id, ...stackCardSize(p, s) }])
      cards.push(id)
      continue
    }
    const img = p.image(id)
    if (!img || (img.stack && p.stack(img.stack))) continue
    const name = img.prompt.trim().split(/\s+/).slice(0, 4).join(' ') || 'Restored'
    const card = p.insertStack(name, { kind: kindOf(img.media?.type), label: name, active_image: img.id })
    p.db.prepare('UPDATE images SET stack = ? WHERE id = ?').run(card.id, img.id)
    placeLoose(p, [{ id: card.id, ...versionCardSize(img) }])
    cards.push(card.id)
  }
  p.touch()
  return cards
}

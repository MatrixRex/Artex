/** Everything in a vector doc that is worked out from other items, brought up to date (checked after every frame, and
 *  after undo and panel changes): boolean results (booleans.ts), repeats' copies (repeat.ts) and text on paths'
 *  glyphs (textPath.ts). Inner items first, so a repeat inside a boolean group is current when the result is worked
 *  out. */
import type { Group, IUI } from 'leafer-editor'
import { isBoolGroup, refresh as refreshBool } from './booleans'
import { isRepeat, refresh as refreshRepeat } from './repeat'
import { isTextPath, refresh as refreshText } from './textPath'
import { refreshWidths } from './widths'
import { refreshAreas } from './areas'

function walk(u: IUI): boolean {
  let changed = false
  if (u.tag === 'Group' && u.data?.vector) for (const c of u.children ?? []) if (!c.data?.repCopies && !c.data?.tpGlyphs) changed = walk(c) || changed
  if (isRepeat(u)) changed = refreshRepeat(u) || changed
  else if (isTextPath(u)) changed = refreshText(u) || changed
  else if (isBoolGroup(u)) changed = refreshBool(u) || changed
  return changed
}

/** True when something changed. (Width points put back by an undo also update their paths' bounds: widths.ts; filled
 *  areas put back are drawn again: areas.ts.) */
export function refreshDoc(doc: Group): boolean {
  let changed = false
  for (const c of doc.children) changed = walk(c) || changed
  refreshWidths(doc)
  refreshAreas(doc)
  return changed
}

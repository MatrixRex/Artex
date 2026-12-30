/** The tools of Paint mode, shown in the tool strip instead of the board's while a card is being painted, grouped in
 *  slots (docs/ui-redesign.md §3.2). Their keys only answer in Paint mode, where the board's tool letters do nothing;
 *  Shift+E still focuses the prompt. */
import { Bandage, Brush, Crop, Eraser, Hand, Lasso, PaintBucket, Pointer, SquareDashed, Stamp } from 'lucide-react'
import type { SlotTool } from '../../components/ui'
import type { PaintTool } from './state'

/** A paint sub-tool, or the hand (the board's, kept in Paint mode). */
export type PaintStripTool = PaintTool | 'hand'

export const PAINT_TOOLS: (SlotTool<PaintStripTool> & { slot: string })[] = [
  { id: 'brush', icon: Brush, name: 'Brush', keys: 'B', slot: 'Brush' },
  { id: 'eraser', icon: Eraser, name: 'Eraser', keys: 'E', slot: 'Eraser' },
  { id: 'clone', icon: Stamp, name: 'Clone', keys: 'S', hint: 'Alt+click the source, then paint', slot: 'Clone' },
  { id: 'heal', icon: Bandage, name: 'Healing', keys: 'J', hint: 'like clone, matched to the colour around where it lands', slot: 'Clone' },
  { id: 'smudge', icon: Pointer, name: 'Smudge', keys: 'R', hint: 'drag the colours along (flow is the strength)', slot: 'Smudge' },
  { id: 'fill', icon: PaintBucket, name: 'Fill', keys: 'G', hint: 'the area of similar colour around the click', slot: 'Fill' },
  { id: 'lasso', icon: Lasso, name: 'Lasso', keys: 'L', hint: 'select an area to paint in', slot: 'Selection' },
  { id: 'mask', icon: SquareDashed, name: 'Mask brush', keys: 'Q', hint: 'paint the selection', slot: 'Selection' },
  { id: 'crop', icon: Crop, name: 'Crop', keys: 'C', hint: 'drag the box or its handles', slot: 'Crop' },
  { id: 'hand', icon: Hand, name: 'Hand', keys: 'H', slot: 'Hand' },
]

/** What the context bar says while each tool is on. */
export const PAINT_HINTS: Partial<Record<PaintStripTool, string>> = {
  clone: 'Alt+click where to copy from, then paint',
  heal: 'Alt+click where to copy from, then paint over what to fix',
  lasso: 'Drag around an area · Shift adds, Alt takes away · a click clears',
  mask: 'Paint the selection · Alt rubs it out',
  hand: 'Drag to move around (or hold Space with any tool)',
  crop: 'Drag the box or its handles · Whole shows the whole picture again · Done or Enter applies, Esc cancels',
}

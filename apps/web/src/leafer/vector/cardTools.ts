/** The tools of an open vector card, shown in the tool strip instead of the board's while a card is open, grouped in
 *  slots (docs/ui-redesign.md §3.2). Keys don't clash with the board's card keys: Shift+E keeps meaning the prompt, so the path eraser is E (the card's eraser, as E is the board's). The paint bucket is in
 *  the point editor (K), as Figma has it in vector edit mode. */
import { Circle, Eraser, Hand, Minus, MousePointer2, MoveUpRight, PenTool, PencilLine, Shapes, Slice, Spline, Square, Star, Triangle } from 'lucide-react'
import type { ToolDef } from '../tools'

export const CARD_TOOLS: ToolDef[] = [
  { id: 'select', icon: MousePointer2, name: 'Select', keys: 'V', slot: 'Move' },
  { id: 'rect', icon: Square, name: 'Rectangle', keys: 'R', slot: 'Shape' },
  { id: 'ellipse', icon: Circle, name: 'Ellipse', keys: 'O', slot: 'Shape' },
  { id: 'polygon', icon: Triangle, name: 'Polygon', slot: 'Shape' },
  { id: 'star', icon: Star, name: 'Star', slot: 'Shape' },
  { id: 'line', icon: Minus, name: 'Line', keys: 'L', slot: 'Shape' },
  { id: 'arrow', icon: MoveUpRight, name: 'Arrow', keys: 'Shift+L', slot: 'Shape' },
  { id: 'pen', icon: PenTool, name: 'Pen', keys: 'P', slot: 'Pen' },
  { id: 'pencil', icon: PencilLine, name: 'Pencil', keys: 'Shift+P', slot: 'Pen' },
  { id: 'width', icon: Spline, name: 'Width', keys: 'Shift+W', hint: 'add and drag width points on a stroke', slot: 'Pen' },
  { id: 'builder', icon: Shapes, name: 'Shape builder', keys: 'Shift+S', hint: 'drag across areas to merge them, Alt to remove', slot: 'Construct' },
  { id: 'cut', icon: Slice, name: 'Cut', keys: 'X', hint: 'drag a line across paths to cut them', slot: 'Construct' },
  { id: 'pathEraser', icon: Eraser, name: 'Path eraser', keys: 'E', hint: 'rub out parts of paths', slot: 'Construct' },
  { id: 'hand', icon: Hand, name: 'Hand', keys: 'H', slot: 'Hand' },
]

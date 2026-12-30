/** What the vector tools show outside session.ts (kept apart so tools.ts can read it without an import cycle). */
import { create } from 'zustand'

/** open: the open vector card's stack (a new card's isn't on the server until it is saved), label: its name; rev changes whenever its panel should read the selection again; dock: where the
 *  Inspector holds the open card's Design panel, null when it isn't showing it; layers: where the left sidebar holds its
 *  layers list (null: the sidebar is hidden, the list floats); close: saves and closes the open card. */
export const useVector = create<{ open: string | null; label: string; saving: boolean; rev: number; dock: HTMLElement | null; layers: HTMLElement | null; close: (() => void) | null }>(() => ({
  open: null,
  label: '',
  saving: false,
  rev: 0,
  dock: null,
  layers: null,
  close: null,
}))

export const bumpVector = () => useVector.setState((s) => ({ rev: s.rev + 1 }))

/** Shape tools: they draw live shapes in a vector card (on the board: in a new one, or the closed one under the press). */
export const SHAPE_TOOLS = ['rect', 'ellipse', 'polygon', 'star', 'line', 'arrow'] as const
export type ShapeTool = (typeof SHAPE_TOOLS)[number]
export const isShapeTool = (t: string): t is ShapeTool => (SHAPE_TOOLS as readonly string[]).includes(t)
/** Region tools (regionTools.ts): shape builder, cut and the path eraser. */
export const REGION_TOOLS = ['builder', 'cut', 'pathEraser'] as const
export type RegionTool = (typeof REGION_TOOLS)[number]
export const isRegionTool = (t: string): t is RegionTool => (REGION_TOOLS as readonly string[]).includes(t)
/** Tools that exist only inside a vector card. */
export const CARD_ONLY_TOOLS = ['width', ...REGION_TOOLS] as const

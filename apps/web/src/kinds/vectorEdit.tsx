/** Vector edit, the vector kind's open view (docs/card-system.md §3.3): the vector session (leafer/vector/session.ts) as
 *  it was, its tools (cardTools.ts) in the strip, its bar, its Design panel in the Inspector and its layers in the left
 *  sidebar. Its state is useVector.open. */
import { PenTool, Spline } from 'lucide-react'
import { useStudio } from '../studio/store'
import { slotsOf, useTools, type Tool } from '../leafer/tools'
import { CARD_TOOLS } from '../leafer/vector/cardTools'
import { useVector } from '../leafer/vector/state'
import { VectorEditBar } from '../leafer/vector/VectorOverlay'
import { EditHeader } from '../components/EditMode'
import type { OpenView } from './types'

const SLOTS = slotsOf(CARD_TOOLS)

export const vectorEdit: OpenView = {
  id: 'vector',
  label: 'Edit',
  hint: 'Open it to edit its paths (double-click)',
  icon: PenTool,
  toolbar: true,
  useCard: () => useVector((s) => s.open),
  card: () => useVector.getState().open,
  opens: (b, card) => b.vector.opens(card),
  enter: (b, card) => void b.vector.enter(card),
  exit: (b) => void b.vector.leave(),
  strip: {
    id: 'card',
    tools: CARD_TOOLS,
    useSlots: () => SLOTS,
    useTool: () => useTools((s) => s.tool),
    pick: (b, id) => b.tools.set(id as Tool),
  },
  bar: ({ b }) => <VectorEditBar vector={b.vector} />,
  inspector: VectorInspector,
  layers: VectorLayers,
  // Inside the open card: open a group, edit a path's points; on another vector card: open it.
  doubleTap: (b, e) => b.vector.doubleTap(e),
}

const setDock = (el: HTMLDivElement | null) => useVector.setState({ dock: el })

/** An open vector card: its Design panel is put here by the card's overlay (its layers go in the left sidebar). */
function VectorInspector() {
  const open = useVector((v) => v.open)
  const label = useVector((v) => v.label)
  const name = useStudio((s) => (open ? (s.stacks[open]?.label ?? label) : label))
  return (
    <>
      <EditHeader icon={Spline} name={name || 'Vector'} mode="Vector edit" />
      <div className="min-h-0 flex-1 overflow-y-auto" ref={setDock} />
    </>
  )
}

const setLayersDock = (el: HTMLDivElement | null) => {
  if (useVector.getState().layers !== el) useVector.setState({ layers: el })
}

/** While a vector card is open, the Layers tab lists the card's own layers (its overlay puts the list here: lock, eye,
 *  rename, drag to reorder); Done or Esc brings the board's cards back. `shown`: this one is on screen (the sidebar, or
 *  floating over the canvas while it is hidden). */
function VectorLayers({ shown }: { shown: boolean }) {
  return <div className="flex min-h-0 flex-1 flex-col" ref={shown ? setLayersDock : undefined} />
}

// The canvas view of a project: cards (stacks) and frames in page coordinates.
import type { CardKind, VersionMedia } from './kinds.ts'
import type { ContextUse } from './context.ts'
import type { ImageEffects } from './imageProcess.ts'

export interface BoardImage {
  id: string
  file: string
  thumb: string
  w: number
  h: number
  op: string
  prompt: string
  created: number
  /** What the version holds besides its poster (see kinds.ts). */
  media?: VersionMedia
  /** Vector versions (from media): the editable Leafer document (.leafer.json) and the SVG the picture was rendered from. */
  doc?: string
  svg?: string
  /** The version's own crop: the uncropped picture and the box on it (file, w and h are then the cropped picture), and
   *  where the cut starts on it in pixels. Paint layers are at the uncropped size; the crop is a window over them. */
  crop?: { file: string; w: number; h: number; box: string; at: [number, number] }
}

export interface BoardStack {
  id: string
  /** What the card holds (kinds.ts): 'chat': a thread with the agent (label: its title, description: the latest answer);
   *  'vector': each version is a vector document, with its picture rendered from it. A kind from a newer Artex comes
   *  through as it is: ask kindSpec, never assume an image. */
  kind: CardKind
  label: string
  description: string
  x: number
  y: number
  w: number
  h: number
  frame: string | null
  busy: boolean
  error: string
  status: string
  origin: string
  image: BoardImage | null
  versions: number
  /** Version image ids, oldest first (for stepping through them on the card). */
  versionIds: string[]
  created: number
  /** Marked as done: picked for a batch export. */
  final: boolean
  tags: string[]
  rating: number
  /** The box this card was cut from (Detect objects, Boxes, a sheet): the source image and the box on it. Extract
   *  draws the boxed part as the card's picture; until then the card shows the crop. */
  box?: CardBox
  /** Optional properties (polycount, size_m, category or any other). */
  props: CardProps
  /** Live, non-destructive image processing effects (applied on render and export). */
  effects?: ImageEffects
  /** Image-to-3D progress ('' = never made). */
  model_status: string
  /** Unity Link: the texture in a Unity project this card replaces (apps/server unity.ts). */
  unity?: BoardUnityLink
  /** Multi-view turnaround made from the card (front/left/back/right), for making 3D models. */
  views: BoardView[]
  viewsBusy: ViewSide[]
  viewsError: string
  /** The drawing layer of the current image (null: none). */
  marks: MarksLayer | null
  /** The paint layers of the current image (null: none). */
  paint?: PaintLayers | null
  /** An empty card's pixel size (what is put into it gets this size). */
  size?: { w: number; h: number }
  /** A chat card's messages, oldest first (with the cards they are about, as they are now). */
  thread?: BoardChatMessage[]
  /** A briefing chat (Chat mode): the agent talks through the requirements before proposing any work. */
  brief?: boolean
}

/** A run plan the agent proposed in a chat (the recipe editor opens it to check and run). */
/** Something in the Archive: a card deleted from the board (with all its versions), or a picture no card holds any
 *  more. It stays on disk until the Archive is cleared. */
export interface ArchiveItem {
  /** The card's id, or the picture's image id. */
  id: string
  type: 'card' | 'image'
  kind: CardKind
  label: string
  /** A chat card's latest answer, a note's text, a picture's prompt. */
  text: string
  image: BoardImage | null
  versions: number
  /** When it was deleted (a picture: when it was made). */
  deleted: number
}

export interface ChatPlan {
  name: string
  steps: { type: string; params?: Record<string, unknown>; note?: string }[]
  maxImages: number
  explanation: string
}

/** A one-click next step under an agent's answer: when its suggestions lead to a picture (a change to a card, a new
 *  picture of an idea), each one as a button that starts it as a run on the chat's cards. */
export interface ChatAction {
  /** The button's text ("Edit image: painted rim", "Create image: teapot variant"). */
  label: string
  plan: ChatPlan
}

/** A project context module the agent proposes in a chat (server chat.ts): written only when the artist creates it. */
export interface ChatContextProposal {
  /** The module it changes ('' for a new one) and its folder ('' the project's, else a linked folder's id). */
  module: string
  folder: string
  name: string
  use: ContextUse
  kinds: string[]
  when: string
  /** The whole guide (for a change: the whole updated guide). */
  body: string
  /** Cards whose pictures become its reference pictures. */
  cards: string[]
  links: string[]
  /** Done: written (made: the module's id); discarded: left. */
  status?: 'done' | 'discarded'
  made?: string
}

/** One message in a chat card. cards: the cards it was about (ids); for a run's result, the cards the run made. */
/** A card's Unity Link: the texture file it replaces, the Unity project it is in, whether each new current version is
 *  sent (auto), each capture goes to the card's chat (review) and the chat's edits run by themselves (rounds), the last
 *  send's status and the card captures land on. */
export interface BoardUnityLink {
  path: string
  root: string
  auto: boolean
  review: boolean
  /** Auto-iterate: rounds left in which the chat's proposed edit runs by itself (0: off). */
  rounds: number
  /** Colour hold: new versions are pulled back to the start version's colour before they are sent. */
  hold: boolean
  status: string
  capture: string
}

/** A tool call as the thread shows it; what runs is what the library holds under its id (server tools.ts). */
export interface ChatToolCall {
  id: string
  /** The connection's name. */
  server: string
  tool: string
  /** JSON. */
  args: string
  status: 'waiting' | 'approved' | 'denied' | 'done' | 'failed'
  result?: string
}

export interface ChatMessage {
  role: 'you' | 'agent'
  text: string
  cards?: string[]
  plan?: ChatPlan
  /** One-click next steps the agent offers with its answer (edit or create a picture from a suggestion). */
  actions?: ChatAction[]
  /** A context module the agent proposes. */
  context?: ChatContextProposal
  /** MCP tools the agent asked to use with this message. */
  tools?: ChatToolCall[]
  /** The result of a run started from the chat's plan (its name): the chat links the cards it made. */
  run?: string
  /** The version each of `cards` showed then (same order): the picture the message is about. */
  images?: string[]
  created: number
}

/** A card a chat message is about, as the board sends it: the picture it showed then (null: cleared from the project)
 *  and whether the card is still on the canvas. */
export interface ChatRef {
  card: string
  label: string
  image: BoardImage | null
  onBoard: boolean
  /** 'chat': another chat attached to a reply (no picture; `text` is its latest answer). Missing on older boards. */
  kind?: CardKind
  text?: string
}

export type BoardChatMessage = ChatMessage & { refs?: ChatRef[] }

/** The cards a chat is linked to: the one it was made beside, then every card a message was about (first seen first). */
export const chatLinks = (origin: string | null | undefined, thread: ChatMessage[] | null | undefined): string[] =>
  [...new Set([origin ?? '', ...(thread ?? []).flatMap((m) => m.cards ?? [])].filter(Boolean))]

/** The canvas blend modes a paint layer can use. */
export type PaintBlend =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'color-dodge' | 'color-burn' | 'hard-light'
  | 'soft-light' | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity'

/** A raster layer painted on an image version, at the picture's full size (a PNG under paint/). */
export interface PaintLayer {
  id: string
  name: string
  file: string
  opacity: number
  blend: PaintBlend
  visible: boolean
}

/** An image version's paint layers, bottom first; `stamp` is when they were last saved. */
export interface PaintLayers {
  stamp: number
  layers: PaintLayer[]
}

/** Marks drawn on one image version: tldraw shape records parented to the card (card-local coordinates) and their
 *  bindings, as drawn on a card `w` wide (scaled when the card is another size). `stamp` is set by the window that
 *  saved it, so that window knows the layer it gets back is its own. */
export interface MarksLayer {
  w: number
  stamp: number
  records: unknown[]
}

export type ViewSide = 'front' | 'left' | 'back' | 'right'
export const VIEW_SIDES: ViewSide[] = ['front', 'left', 'back', 'right']

export interface BoardView {
  side: ViewSide
  image: BoardImage
  /** Made from an older version than the card's current image. */
  stale: boolean
}

/** Optional card properties, e.g. { polycount: 1800, size_m: 0.6, category: 'prop' }. */
export type CardProps = Record<string, string | number>

export interface CardBox {
  /** The image the box is on (an image id) and its file and size. */
  image: string
  file: string
  w: number
  h: number
  /** "x0,y0,x1,y1", 0-1, top-left origin. */
  rect: string
}

export interface HistoryImage extends BoardImage {
  parents: string[]
  /** A parent image belongs to another card (this version was cut or made from it): that card. */
  from?: { stack: string; label: string }
  resolved: string
  params: Record<string, unknown>
  /** This version has a drawing layer. */
  marks: boolean
}

export interface BoardFrame {
  id: string
  name: string
  x: number
  y: number
  w: number
  h: number
  collapsed?: boolean
}

export interface Board {
  id: string
  name: string
  rev: number
  /** The image picked as the project image ('' when none, or it was an uploaded file). */
  coverImage: string
  stacks: BoardStack[]
  frames: BoardFrame[]
  /** Free tldraw shapes (notes, arrows, drawings): stored as-is. */
  extra: unknown[]
}

export interface BoardPatch {
  stacks?: { id: string; x?: number; y?: number; w?: number; h?: number; frame?: string | null; label?: string; hidden?: boolean; final?: boolean; tags?: string[]; rating?: number
    /** The source box: a new rect (on the same image, unless image is given); null removes it. */
    box?: { image?: string; rect: string } | null
    /** Replaces the card's properties (null or {} clears them). */
    props?: CardProps | null
    /** Live image processing effects (null or {} clears them). */
    effects?: ImageEffects | null
    /** An empty card's pixel size (the card keeps its width and takes the new aspect). */
    size?: { w: number; h: number } }[]
  /** Drawing layers: replace the layer of an image version (no records: remove it). */
  marks?: { stack: string; image: string; w: number; stamp: number; records: unknown[] }[]
  frames?: { id: string; name?: string; x?: number; y?: number; w?: number; h?: number; collapsed?: boolean }[]
  deleteFrames?: string[]
  extra?: unknown[]
}

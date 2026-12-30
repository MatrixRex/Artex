// What a card holds is its kind, and the kind decides what the card can do (docs/card-system.md). Shared code asks the
// spec (kindSpec(s.kind).caps.paint, hasPoster(s.kind)) instead of comparing kind names; the web app adds how each kind
// looks and acts (apps/web/src/kinds).

/** The kinds this version of Artex knows. 'empty' has a pixel size and nothing yet, and becomes whatever is put into
 *  it; 'animation' is a sprite sheet played as frames (animation.ts); 'video' a video file (its poster a frame the
 *  browser picked); 'model' a 3D model (.glb / .gltf; its poster a render); 'chat' is a thread with the agent (note
 *  cards from before load as chats); 'slides' a deck of 16:9 slides the agent writes (slides.ts; its poster the first
 *  slide). */
export type CardKind = 'empty' | 'image' | 'vector' | 'animation' | 'video' | 'model' | 'chat' | 'slides'

/** The Export submenus a kind offers. */
export type ExportGroup = 'image' | 'vector' | 'animation' | 'video' | 'model' | 'slides'

export interface KindSpec {
  id: CardKind
  label: string
  /** Has a version history. */
  versions: boolean
  /** Its versions have a poster (a raster: thumbs, picture actions, marks, references, contact sheets). */
  poster: boolean
  /** The card is stored with a 30-unit label strip under its picture (layout, saved sizes). */
  strip: boolean
  /** The media type its versions hold besides the poster (VersionMedia.type), null for none. */
  media: string | null
  caps: {
    /** Paint layers. */
    paint?: boolean
    /** AI edits that make a new picture (Edit, Repaint, Adjust, presets, Detect, Boxes). */
    pictureEdits?: boolean
    /** Crop / extend a version or a box. */
    crop?: boolean
    /** Resizing keeps the aspect ratio. */
    lockRatio?: boolean
    /** Can be traced into a vector card (Vectorize). */
    trace?: boolean
    /** Has time: in-card play / pause. */
    play?: boolean
    /** Holds the agent's answers in words (answer presets add to it; Make solid reads the latest). */
    answers?: boolean
  }
  /** File types it takes (drop, Import). */
  imports: string[]
  exports: ExportGroup[]
}

export const KINDS: Record<CardKind, KindSpec> = {
  empty: {
    id: 'empty',
    label: 'Empty',
    versions: false,
    poster: false,
    strip: false,
    media: null,
    caps: {},
    imports: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
    exports: [],
  },
  image: {
    id: 'image',
    label: 'Image',
    versions: true,
    poster: true,
    strip: true,
    media: null,
    caps: { paint: true, pictureEdits: true, crop: true, lockRatio: true, trace: true },
    imports: ['image/png', 'image/jpeg', 'image/webp'],
    exports: ['image'],
  },
  vector: {
    id: 'vector',
    label: 'Vector',
    versions: true,
    poster: true,
    strip: true,
    media: 'vector',
    caps: { lockRatio: true },
    imports: ['image/svg+xml'],
    exports: ['image', 'vector'],
  },
  animation: {
    id: 'animation',
    label: 'Animation',
    versions: true,
    poster: true,
    strip: true,
    media: 'animation',
    // AI edits work on the whole sheet; no paint layers or crop (they would not line up with the grid).
    caps: { pictureEdits: true, play: true },
    imports: ['image/gif'],
    exports: ['image', 'animation'],
  },
  video: {
    id: 'video',
    label: 'Video',
    versions: true,
    poster: true,
    strip: true,
    media: 'video',
    // No AI edits on a video: Extract frame makes an image card to edit.
    caps: { play: true },
    imports: ['video/mp4', 'video/webm'],
    exports: ['image', 'video'],
  },
  model: {
    id: 'model',
    label: '3D model',
    versions: true,
    poster: true,
    strip: true,
    media: 'model',
    // Not edited as a picture: Render makes an image card to edit.
    caps: {},
    imports: ['model/gltf-binary', 'model/gltf+json'],
    exports: ['image', 'model'],
  },
  slides: {
    id: 'slides',
    label: 'Slides',
    versions: true,
    poster: true,
    strip: true,
    media: 'slides',
    // Changed by prompt (the agent rewrites the spec), not as a picture; Play shows the live page in the card.
    caps: { play: true, lockRatio: true },
    imports: [],
    exports: ['image', 'slides'],
  },
  chat: {
    id: 'chat',
    label: 'Chat',
    versions: false,
    poster: false,
    strip: false,
    media: null,
    caps: { answers: true },
    imports: [],
    exports: [],
  },
}

/** A kind this Artex does not know (a card from a newer one): kept as it is, never treated as an image. */
export const UNKNOWN_KIND: Omit<KindSpec, 'id'> & { id: string } = {
  id: '',
  label: 'Unknown',
  versions: true,
  poster: false,
  strip: true,
  media: null,
  caps: {},
  imports: [],
  exports: [],
}

export const isCardKind = (kind: string): kind is CardKind => Object.prototype.hasOwnProperty.call(KINDS, kind)

/** The spec of a kind; an unknown kind gets UNKNOWN_KIND (with its own id). */
export const kindSpec = (kind: string): Omit<KindSpec, 'id'> & { id: string } =>
  isCardKind(kind) ? KINDS[kind] : { ...UNKNOWN_KIND, id: kind }

/** Its versions have a poster: the card is a picture to the rest of the app. */
export const hasPoster = (kind: string) => kindSpec(kind).poster

export const caps = (kind: string) => kindSpec(kind).caps

/** The kinds that have a cap (for a query over cards). */
export const kindsWith = (cap: keyof KindSpec['caps']) => (Object.keys(KINDS) as CardKind[]).filter((k) => KINDS[k].caps[cap])

/** What a version holds besides its poster (the version's file): a vector's document and SVG, an animation's grid
 *  (animation.ts), a video (VideoMeta), later a model. Files are project-relative and written once; meta holds the
 *  version's settings. */
export interface VersionMedia {
  type: string
  files: Record<string, string>
  meta?: Record<string, unknown>
}

/** A video version's meta (files: { video }): its length, frame rate (guessed: the browser does not tell), size, where
 *  the poster was taken and the in / out range Extract frames uses (seconds). */
export interface VideoMeta {
  duration: number
  fps: number
  w: number
  h: number
  poster?: number
  in?: number
  out?: number
}

/** A camera on a model: where it is, what it looks at, its vertical field of view (degrees). */
export interface ModelCamera {
  position: [number, number, number]
  target: [number, number, number]
  fov: number
}

/** A model version's meta (files: { model }): what the file holds (read by the browser on import) and the camera the
 *  poster was rendered from. posterFromSource: the poster is not yet a render of the model (a generated one): the
 *  browser renders a real one. */
export interface ModelMeta {
  polycount: number
  meshes: number
  materials: number
  size: [number, number, number]
  camera?: ModelCamera
  /** How the poster was rendered in the 3D view (it opens with these again); none: Lit, Studio, no background. */
  look?: ModelLook
  posterFromSource?: boolean
}

export type CavityType = 'both' | 'screen' | 'world'

export interface ModelLook {
  lighting: 'studio' | 'soft' | 'dramatic'
  shading: 'lit' | 'shaded' | 'unlit'
  backdrop: 'transparent' | 'grey' | 'dark'
  /** Screen-space / world-space cavity & edge highlight intensity (0..1; 0 = off). */
  cavity?: number
  /** Which cavity pass runs: 'screen' (edges/creases), 'world' (3D hemisphere AO), or 'both'. */
  cavityType?: CavityType
}

export const DEFAULT_MODEL_LOOK: ModelLook = { lighting: 'studio', shading: 'lit', backdrop: 'transparent', cavity: 0.5, cavityType: 'both' }

export const modelMeta = (m: VersionMedia | null | undefined): ModelMeta | null =>
  m?.type === 'model' && m.files.model ? ({ polycount: 0, meshes: 0, materials: 0, size: [0, 0, 0], ...(m.meta as Partial<ModelMeta>) } as ModelMeta) : null

export const videoMeta = (m: VersionMedia | null | undefined): VideoMeta | null =>
  m?.type === 'video' && m.files.video ? ({ duration: 0, fps: 30, w: 0, h: 0, ...(m.meta as Partial<VideoMeta>) } as VideoMeta) : null

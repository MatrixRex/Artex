// The project context (server context.ts): the guides a team writes for the project, as modules. Each module is a
// Markdown file with a short front matter that says when it applies; the project's own are in its context/ folder,
// and folders kept elsewhere (a game repo's art guides) can be linked.

/** When a module applies: always, when it fits the picture (by type, frame or the AI's pick), or only when named. */
export type ContextUse = 'always' | 'auto' | 'manual'

export const CONTEXT_USES: { value: ContextUse; label: string; hint: string }[] = [
  { value: 'always', label: 'Always', hint: 'Every picture and chat of the project' },
  { value: 'auto', label: 'Auto', hint: 'Pictures of its types, in its frames, or that the AI finds it fits' },
  { value: 'manual', label: 'Manual', hint: 'Only when picked in the prompt bar or for a frame' },
]

/** What a picture is, as a module's `kinds` names it: matched without asking the AI. */
export const CONTEXT_KINDS: { value: string; label: string; hint: string }[] = [
  { value: 'concept', label: 'Concept art', hint: 'With the Concept painting style' },
  { value: '3d', label: '3D references', hint: 'With the 3D asset reference style' },
  { value: 'icon', label: 'Icons', hint: 'Vector icons and logos' },
  { value: 'illustration', label: 'Illustrations', hint: 'Vector illustrations' },
  { value: 'texture', label: 'Textures', hint: 'Seamless textures' },
  { value: 'sheet', label: 'Sheets', hint: 'Asset sheets (Plan & sheets, Sheet of cards)' },
  { value: 'extract', label: 'Extract', hint: 'An element drawn on its own from a box' },
  { value: 'animation', label: 'Animations', hint: 'Sprite sheets of an animation' },
  { value: 'ui', label: 'UI', hint: 'No automatic match: pick it, tie it to a frame, or let the AI find it' },
]

/** A doc a module links to: a file on this computer or a web page. */
export interface ContextLink {
  url: string
  /** Its text's length now (0 when it couldn't be read). */
  chars: number
  /** Why it couldn't be read or fetched the last time ('' when it could). */
  error: string
  /** A page: when it was last fetched; a file: when it last changed (ms; 0 never). */
  fetched: number
}

export interface ContextModule {
  /** The file's name without .md; a project module hides a linked one of the same id. */
  id: string
  /** '' for the project's context/ folder, else the linked folder's id. */
  folder: string
  name: string
  /** Its full path ('' for an older project's brief and style notes, until saved). */
  file: string
  use: ContextUse
  kinds: string[]
  /** What it is for, in a few words: what the AI reads to pick it. */
  when: string
  links: ContextLink[]
  /** Reference pictures, relative to the module's file. */
  refs: string[]
  /** The guide (Markdown, without the front matter). */
  body: string
  /** A project module of the same id is used instead. */
  hidden?: boolean
}

export interface ContextFolder {
  id: string
  /** As shared (relative to the project folder when it can be). */
  path: string
  /** Where it is on this computer. */
  abs: string
  found: boolean
  /** Files changed in it and not committed, when it is in a git repository (null when it isn't). */
  changed: number | null
}

export interface ProjectContext {
  /** New pictures use the context (chats and plans always read it). */
  use: boolean
  /** The AI picks the auto modules that fit a picture nothing else picked modules for. */
  autoPick: boolean
  /** The project's context/ folder. */
  dir: string
  modules: ContextModule[]
  folders: ContextFolder[]
  /** Frame id → the modules its pictures use. */
  frames: Record<string, string[]>
}

/** A module a picture was made with (its params.context): v tells versions apart. */
export interface ContextUsed {
  id: string
  name: string
  v: string
}

/** Starting points for a new module: its settings, the sections of its guide and what the AI looks for when it writes
 *  one from reference cards. */
export interface ContextTemplate {
  id: string
  name: string
  use: ContextUse
  kinds: string[]
  when: string
  sections: string[]
  focus: string
}

export const CONTEXT_TEMPLATES: ContextTemplate[] = [
  {
    id: 'project', name: 'Project', use: 'always', kinds: [], when: 'the whole project',
    sections: ['Brief', 'Art style', 'Palette', 'Shapes and proportions', 'Lighting and shading', 'Do', "Don't"],
    focus: 'the art style every picture of the project shares; keep it short, the other modules add the details per kind of picture',
  },
  {
    id: 'concept', name: 'Concept art', use: 'auto', kinds: ['concept'], when: 'concept paintings, key art, environment and mood pieces',
    sections: ['Purpose', 'Rendering', 'Composition and camera', 'Lighting and mood', 'Palette', 'Do', "Don't"],
    focus: 'how concept paintings are rendered and composed: brushwork, value structure, depth, mood, camera',
  },
  {
    id: 'icons', name: 'Icons', use: 'auto', kinds: ['icon'], when: 'inventory, item and skill icons, emblems and badges',
    sections: ['Shape and silhouette', 'Outline and shading', 'Palette and backgrounds', 'Framing and padding', 'Do', "Don't"],
    focus: 'what makes an icon of this project: silhouette, outline, shading steps, background or frame, padding, readability at small sizes',
  },
  {
    id: 'ui', name: 'UI', use: 'auto', kinds: ['ui'], when: 'UI panels, buttons, frames, HUD and menus',
    sections: ['Style', 'Panels and frames', 'Buttons and states', 'Typography', 'Palette', 'Do', "Don't"],
    focus: 'the UI kit: panel and frame shapes, materials, borders, corner treatment, button states, type, palette',
  },
  {
    id: '3d-reference', name: '3D reference', use: 'auto', kinds: ['3d', 'extract'], when: 'pictures of objects that will be made into 3D models',
    sections: ['Shapes and proportions', 'Materials', 'View and framing', 'Lighting', 'Clean for 3D', 'Do', "Don't"],
    focus:
      'objects drawn so they convert well into 3D models: whole object visible with margin, 3/4 view, even light, no cast ' +
      'shadows or glow, readable material breaks, plausible thickness and construction; and the shapes, materials and ' +
      'proportions of this project',
  },
  {
    id: 'characters', name: 'Characters', use: 'auto', kinds: [], when: 'characters, creatures and NPCs',
    sections: ['Proportions', 'Faces and expressions', 'Costume and materials', 'Pose and view', 'Palette', 'Do', "Don't"],
    focus: 'characters: head-to-body proportions, faces, costume language, materials, poses and the view they are shown in',
  },
  {
    id: 'environment', name: 'Environment', use: 'auto', kinds: [], when: 'environment pieces, props and level art',
    sections: ['Shapes and construction', 'Materials and wear', 'Scale', 'Palette', 'Do', "Don't"],
    focus: 'environment art and props: construction, materials, wear, scale cues and how pieces fit together',
  },
  {
    id: 'textures', name: 'Textures', use: 'auto', kinds: ['texture'], when: 'tileable textures and materials',
    sections: ['Materials', 'Detail and scale', 'Palette and value', 'Do', "Don't"],
    focus: 'tileable materials: level of detail, scale, value range, how stylised the surfaces are',
  },
  {
    id: 'blank', name: 'New module', use: 'manual', kinds: [], when: '',
    sections: ['Guide', 'Do', "Don't"],
    focus: 'what the references have in common that a new picture of this kind should match',
  },
]

/** A module the AI proposes from an imported guide (server contextImport.ts), for the artist to review. */
export interface ContextProposal {
  id: string
  name: string
  use: ContextUse
  kinds: string[]
  when: string
  body: string
  /** The guide's pictures (1-based) that illustrate it: its reference pictures once created. */
  images: number[]
}

/** A guide read and split, waiting for review. */
export interface ContextImport {
  id: string
  title: string
  source: string
  proposals: ContextProposal[]
  /** How many pictures the guide has. */
  pictures: number
  /** What the AI left out, in a sentence. */
  leftOut: string
}

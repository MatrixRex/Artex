import type { SlidesOp } from '../kinds/slides'
import type { AnimGrid, ArchiveItem, ModelCamera, ModelMeta, VideoMeta, Board, BoardPatch, Box, GenerateRequest, HistoryImage, PaintLayers, Preset, ContextImport, ContextProposal, ContextUse, ProjectContext, ProjectMemory, ProjectSummary, Recipe, RecipeRunView, Settings, GlobalSettings, Step, VariationRequest, ViewSide, AiState, Entry, Role, TestResult, McpTool, McpSuggestions, ToolPermission, SignInFlow, LinkFlow, LinkStep, ErrorHelp } from './types'

export type EditKind = 'edit' | 'marks' | 'inpaint' | 'extend' | 'remove_bg' | 'seamless' | 'restyle'

export interface EditRequest {
  stack: string
  kind: EditKind
  text?: string
  styles?: string[]
  quality?: string
  model?: string
  marks?: string
  mask?: string
  extend?: { left: number; right: number; top: number; bottom: number }
  /** kind 'extend': redraw the whole picture (consistent, softer) instead of keeping the original's pixels. */
  redraw?: boolean
  /** kind 'edit': the agent looks at the image, writes the instruction from this short request, and checks the result. */
  agent?: boolean
  /** A slide card: the slide the edit is aimed at (the one on show); none for the whole deck. */
  page?: string
}

export interface RepromptRequest {
  stack: string
  image?: string
  text: string
  refs?: string[]
}

/** Work queued on its own (not by a recipe run): one row of the Runs list. */
export interface BatchRun {
  id: number
  title: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  total: number
  done: number
  failed: number
  cancelled: number
  running: number
  created: number
  error: string
  stacks: string[]
}

// The open project lives in the URL (#p=<id>) so a reload or a second window stays on it.
export function currentProjectId() {
  return new URLSearchParams(location.hash.slice(1)).get('p') ?? ''
}

export function openProject(id: string) {
  location.hash = id ? `p=${encodeURIComponent(id)}` : ''
}

export class ApiError extends Error {}

/** Version history of a project (git.ts on the server). */
export interface GitStatus {
  git: boolean
  lfs: boolean
  enabled: boolean
  root: string
  prefix: string
  branch: string
  upstream: string
  ahead: number
  behind: number
  changes: { path: string; kind: string; card?: string; label?: string }[]
  broken: { path: string; why: string }[]
  identity: boolean
}
export interface GitVersion {
  sha: string
  short: string
  subject: string
  author: string
  time: number
  thumb: boolean
}

// The part of the board on screen (page coordinates), sent with every request so the server puts new cards in view.
let boardView = ''
export function setBoardView(r: { x: number; y: number; w: number; h: number } | null) {
  boardView = r ? [r.x, r.y, r.w, r.h].map(Math.round).join(',') : ''
}
const viewHeader = (): Record<string, string> => (boardView ? { 'X-View': boardView } : {})

async function call<T>(path: string, body?: unknown, keepalive = false): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    keepalive,
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? viewHeader() : { 'Content-Type': 'application/json', 'X-Studio': '1', ...viewHeader() },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(data.error ?? `HTTP ${res.status}`)
  return data as T
}

const p = (path: string, project = currentProjectId()) => `p/${encodeURIComponent(project)}/${path}`

/** Project files are immutable (every edit is a new file), so no cache-busting is needed. */
export const fileUrl = (path: string, _bust?: string | number) =>
  `/api/${p('file')}?p=${encodeURIComponent(path)}`

/** A picture of a guide being imported, small. */
export const importImageUrl = (id: string, n: number) => `/api/${p(`context/import/${id}/image/${n}`)}`

/** A project context module's reference picture, small; `bust` changes when the module's file does. */
export const contextRefUrl = (folder: string, id: string, ref: string, bust = '') =>
  `/api/${p('context/ref')}?folder=${encodeURIComponent(folder)}&id=${encodeURIComponent(id)}&ref=${encodeURIComponent(ref)}&v=${encodeURIComponent(bust)}`

export const api = {
  projects: () => call<{ projects: ProjectSummary[] }>('projects'),
  createProject: (name: string, from?: string, location?: string) => call<{ id: string }>('projects', { name, from, location }),
  /** Open a project folder from anywhere (copy: it was a copy of a listed project and got its own id). */
  openFolder: (folder: string) => call<{ id: string; copy: boolean }>('projects/open', { folder }),
  locateProject: (id: string, folder: string) => call<{ id: string }>('projects/locate', { id, folder }),
  forgetProject: (id: string) => call<{ ok: true }>('projects/forget', { id }),
  revealProject: (id: string) => call<{ ok: true }>(`p/${encodeURIComponent(id)}/reveal`, {}),
  /** Open a picked path: a project folder, its project.artex, or a packed .artex file (unpacked into the library). */
  openPath: (path: string) => call<{ id: string; copy: boolean; unpacked?: string }>('projects/open-path', { path }),
  /** An .artex file dropped on the window. */
  openUpload: async (file: File) => {
    const res = await fetch('/api/projects/open-upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Studio': '1' }, body: file })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new ApiError(data.error ?? `HTTP ${res.status}`)
    return data as { id: string; copy: boolean; unpacked?: string }
  },
  /** The suggested .artex file name and the folder the project is in. */
  exportName: () => call<{ name: string; folder: string }>(p('export-name')),
  /** Write the project to an .artex file (current: only the versions on show). */
  exportProject: (path: string, current: boolean) => call<{ bytes: number; files: number }>(p('export'), { path, current }),
  gitStatus: () => call<GitStatus>(p('git')),
  gitLog: (card?: string) => call<{ versions: GitVersion[] }>(p(`git/log${card ? `?card=${encodeURIComponent(card)}` : ''}`)),
  gitThumbUrl: (sha: string) => `/api/${p('git/thumb')}?sha=${sha}`,
  gitEnable: () => call<GitStatus>(p('git/enable'), {}),
  gitSave: (message: string) => call<{ sha: string }>(p('git/save'), { message }),
  /** Bring the project (or one card) back to a version, as a new version; unsaved changes are saved first or dropped. */
  gitRestore: (sha: string, card?: string, changes?: 'save' | 'discard') => call<GitStatus>(p('git/restore'), { sha, card, changes }),
  gitCopy: (sha: string) => call<{ id: string }>(p('git/copy'), { sha }),
  exportPlan: (stacks: string[], format?: string) =>
    call<{ files: { name: string; image: string }[] }>(p(`export-plan?stacks=${stacks.map(encodeURIComponent).join(',')}${format ? `&format=${format}` : ''}`)),
  exportImageUrl: (image: string, format?: string) => `/api/${p(`export-image/${encodeURIComponent(image)}`)}${format ? `?format=${format}` : ''}`,
  exportUrl: (current: boolean) => `/api/${p('export')}${current ? '?current=1' : ''}`,
  /** A file or folder dialog with a real path: the desktop app's own, else a Windows one shown by the server; null when cancelled. */
  dialog: (o: { kind: 'folder' | 'open' | 'save'; title?: string; initial?: string; filter?: string; name?: string }) =>
    window.artexDesktop ? window.artexDesktop.dialog(o) : call<{ path: string | null }>('dialog', o).then((r) => r.path),
  /** The app window's bounds, so the next launch opens it there. */
  saveWindow: (b: { x: number; y: number; w: number; h: number; max: boolean } | { max: true }, keepalive = false) => call<{ ok: true }>('window', b, keepalive),
  /** Set the project image from one of its images or an uploaded file (data URL), or clear it. */
  setCover: (id: string, src: { image: string } | { data: string } | { clear: true }) => call<{ ok: true }>(`p/${encodeURIComponent(id)}/cover`, src),
  renameProject: (id: string, name: string) => call<{ ok: true }>(`p/${encodeURIComponent(id)}/rename`, { name }),
  deleteProject: (id: string) => call<{ ok: true }>(`p/${encodeURIComponent(id)}/delete`, {}),
  health: () => call<{ version: string }>('health'),
  /** AI connections and roles (server ai/). Keys go in and never come back. */
  ai: () => call<AiState>('ai'),
  saveAiEntry: (e: Partial<Entry>) => call<{ id: string; state: AiState }>('ai/entries', e),
  deleteAiEntry: (id: string) => call<AiState>('ai/entries/delete', { id }),
  /** '' removes a key. */
  setAiKey: (entry: string, value: string) => call<AiState>('ai/secrets', { entry, value }),
  setAiRole: (role: Role, ref: string) => call<AiState>('ai/roles', { role, ref }),
  decideToolCall: (chat: string, id: string, allow: boolean) => call<{ ok: true }>(p(`cards/${encodeURIComponent(chat)}/tool-call`), { call: id, allow }),
  pasteMcp: (json: string) => call<{ ids: string[]; state: AiState }>('ai/mcp/paste', { json }),
  mcpTools: (id: string) => call<{ tools: McpTool[]; suggested: McpSuggestions }>('ai/mcp/tools', { id }),
  mcpSignIn: (id: string) => call<{ url: string }>('ai/mcp/signin', { id }),
  /** The Text model's help with an error shown (null: none to give). */
  errorHelp: (error: string) => call<{ help: ErrorHelp | null }>('ai/help', { error }),
  runHelp: (id: string, action: number) => call<{ help: ErrorHelp | null }>('ai/help/run', { id, action }),
  setToolPermission: (id: string, tool: string, permission: ToolPermission) => call<AiState>('ai/tools', { id, tool, permission }),
  /** One-click set-up (server ai/signin.ts). */
  signInFlow: () => call<{ flow: SignInFlow | null }>('ai/signin'),
  startSignIn: (o: { preset?: string; entry?: string; install?: boolean; way?: number; switch?: boolean }) => call<{ flow: SignInFlow }>('ai/signin', o),
  sendSignInCode: (id: string, code: string) => call<{ flow: SignInFlow | null }>('ai/signin/code', { id, code }),
  cancelSignIn: (id: string) => call<{ flow: SignInFlow | null }>('ai/signin/cancel', { id }),
  connectAiKey: (preset: string, key: string) => call<{ flow: SignInFlow }>('ai/signin/key', { preset, key }),
  signOutAi: (entry: string) => call<AiState>('ai/signout', { entry }),
  /** Adding an MCP server from a link (server ai/link.ts). */
  linkFlow: () => call<{ flow: LinkFlow | null }>('ai/link'),
  startLink: (link: string) => call<{ flow: LinkFlow }>('ai/link', { link }),
  nextLink: (id: string, from: LinkStep, secrets?: Record<string, string>) => call<{ flow: LinkFlow }>('ai/link/next', { id, from, secrets }),
  runLinkStep: (id: string, step: number) => call<{ flow: LinkFlow }>('ai/link/run', { id, step }),
  cancelLink: (id: string) => call<{ flow: LinkFlow | null }>('ai/link/cancel', { id }),
  testAi: (id: string, spend = false) => call<{ result: TestResult; state: AiState }>('ai/test', { id, spend }),
  presets: () => call<{ presets: Preset[] }>('presets'),
  savePreset: (preset: Partial<Preset>) => call<{ preset: Preset }>('presets', preset),
  deletePreset: (id: string) => call<{ ok: true }>('presets/delete', { id }),
  resetPreset: (id: string) => call<{ ok: true }>('presets/reset', { id }),
  enhance: (prompt: string, styles: string[]) => call<{ prompt: string }>('enhance', { prompt, styles }),
  recipes: () => call<{ recipes: Recipe[] }>('recipes'),
  saveRecipe: (r: Partial<Recipe>) => call<{ recipe: Recipe }>('recipes', r),
  deleteRecipe: (id: string) => call<{ ok: true }>('recipes/delete', { id }),
  resetRecipe: (id: string) => call<{ ok: true }>('recipes/reset', { id }),
  usage: () => call<{ images: number; calls: number; input_tokens: number; output_tokens: number }>('usage'),

  /** The settings every project shares (Settings on the Projects screen). */
  globalSettings: () => call<GlobalSettings>('settings'),
  setGlobalSettings: (s: Partial<GlobalSettings>) => call<GlobalSettings>('settings', s),
  /** The project's settings with the global ones (the Settings dialog). */
  settings: () => call<Settings>(p('settings')),
  setSettings: (s: Partial<Settings>) => call<Settings>(p('settings'), s),
  /** The project context (its modules and linked folders): opening it fetches linked pages 10 minutes old. */
  context: () => call<ProjectContext>(p('context')),
  setContext: (c: { use?: boolean; autoPick?: boolean; frames?: Record<string, string[]> }) => call<ProjectContext>(p('context'), c),
  /** Write a module's file (no id: a new one, named after it). */
  saveModule: (m: { id?: string; folder: string; name: string; use: ContextUse; kinds: string[]; when: string; links: string[]; refs?: string[]; body: string }) =>
    call<{ id: string; context: ProjectContext }>(p('context/module'), m),
  deleteModule: (folder: string, id: string) => call<ProjectContext>(p('context/module/delete'), { folder, id }),
  /** Link a folder of modules kept elsewhere, unlink one, or say where a linked one is on this computer. */
  contextFolders: (b: { add?: string; remove?: string; locate?: string; path?: string }) => call<ProjectContext>(p('context/folders'), b),
  refreshContext: () => call<ProjectContext>(p('context/refresh'), {}),
  /** A context module an agent proposed in a chat: create it, leave it, or mark it done after it was edited and saved. */
  settleProposal: (chat: string, at: number, action: 'create' | 'discard' | 'done', made?: string) =>
    call<{ id: string; context: ProjectContext }>(p(`cards/${encodeURIComponent(chat)}/context-proposal`), { at, action, made }),
  /** Import guide: read a guide (a file or a link) and have the AI split it into proposed modules; nothing is written. */
  importGuide: (src: { file?: string; url?: string }) => call<ContextImport>(p('context/import'), src),
  /** Write the accepted modules into the project's folder, a linked one or a new folder (then linked). */
  createImported: (id: string, b: { folder?: string; newFolder?: string; modules: ContextProposal[] }) =>
    call<{ folder: string; made: string[]; context: ProjectContext }>(p(`context/import/${id}/create`), b),
  /** Add cards' pictures to a module's reference pictures (copied next to its file), or take one off. */
  contextRefs: (b: { folder: string; id: string; add?: string[]; remove?: string }) => call<ProjectContext>(p('context/refs'), b),
  /** The project memory: notes taken from finished chats. */
  memory: () => call<ProjectMemory>(p('memory')),
  setMemory: (m: { use?: boolean; add?: string; edit?: { id: string; text: string }; remove?: string }) => call<ProjectMemory>(p('memory'), m),
  /** The AI writes a module's guide from reference cards (or brings `text` up to date with them); nothing is saved. */
  draftContext: (d: { cards: string[]; text: string; template?: string; name?: string; when?: string }) => call<{ text: string }>(p('context/draft'), d),
  board: () => call<Board>(p('board')),
  /** keepalive lets the last edits go out while the window is closing; project pins them to the board they came from
   * (switching tabs changes the open project before the old canvas sends its last edits). */
  patchBoard: (b: BoardPatch, keepalive = false, project?: string) => call<{ ok: true }>(p('board', project), b, keepalive),
  addImages: (files: { data: string; name?: string }[], at?: { x: number; y: number }, into?: string) => call<{ ids: string[] }>(p('images'), { files, ...at, ...(into ? { into } : {}) }),
  /** A new empty card (pixel size; board rect, else a free spot). */
  newEmpty: (b: { size?: { w: number; h: number }; x?: number; y?: number; w?: number; h?: number; label?: string; frame?: string | null }) => call<{ id: string }>(p('cards/empty'), b),
  /** Animation cards: the grid of the version shown, Detect grid, an image card's picture as a sheet (a new card), Make
   *  animation from an image card (a new card), and the sheet edits. */
  setGrid: (id: string, grid: Partial<AnimGrid>) => call<{ grid: AnimGrid }>(p(`cards/${encodeURIComponent(id)}/grid`), { grid }),
  detectGrid: (id: string) => call<{ grid: AnimGrid }>(p(`cards/${encodeURIComponent(id)}/detect-grid`), {}),
  asSheet: (id: string) => call<{ id: string }>(p(`cards/${encodeURIComponent(id)}/as-sheet`), {}),
  makeAnimation: (id: string, o: { text?: string; cols: number; rows: number; quality?: string; model?: string }) => call<{ id: string }>(p(`cards/${encodeURIComponent(id)}/make-animation`), o),
  /** Make frames consistent: the frames lined up as a new version (image null: nothing needed to move). */
  alignFrames: (id: string) => call<{ image: string | null; prev: string; most: number }>(p(`cards/${encodeURIComponent(id)}/align-frames`), {}),
  animationEdit: (id: string, o: { kind: 'frame'; frame?: number; text?: string; quality?: string; model?: string }) => call<{ ok: true }>(p(`cards/${encodeURIComponent(id)}/animation-edit`), o),
  /** Video cards: a dropped video with the poster the browser took (into an empty card when `into`), Set poster, the
   *  in / out range, and the frames the browser took (Extract frame: an image card; Extract frames: an animation card). */
  addVideo: async (file: File, poster: Blob, meta: VideoMeta, at?: { x: number; y: number }, into?: string) => {
    const form = new FormData()
    form.append('file', file)
    form.append('poster', poster, 'poster.png')
    form.append('meta', JSON.stringify(meta))
    if (at) {
      form.append('x', String(at.x))
      form.append('y', String(at.y))
    }
    if (into) form.append('into', into)
    const res = await fetch(`/api/${p('videos')}`, { method: 'POST', headers: { 'X-Studio': '1', ...viewHeader() }, body: form })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new ApiError(data.error ?? `HTTP ${res.status}`)
    return data as { id: string }
  },
  /** 3D model cards: a dropped model with the poster rendered here (into an empty card when `into`), a new poster from
   *  a view, and renders as new image cards. */
  addModel: async (file: File, poster: Blob, meta: ModelMeta, at?: { x: number; y: number }, into?: string) => {
    const form = new FormData()
    form.append('file', file)
    form.append('poster', poster, 'poster.png')
    form.append('meta', JSON.stringify(meta))
    if (at) {
      form.append('x', String(at.x))
      form.append('y', String(at.y))
    }
    if (into) form.append('into', into)
    const res = await fetch(`/api/${p('models')}`, { method: 'POST', headers: { 'X-Studio': '1', ...viewHeader() }, body: form })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new ApiError(data.error ?? `HTTP ${res.status}`)
    return data as { id: string }
  },
  setModelPoster: (id: string, png: string, camera: ModelCamera, stats?: Partial<ModelMeta>, prompt?: string) =>
    call<{ image: string }>(p(`cards/${encodeURIComponent(id)}/model-poster`), { png, camera, stats, prompt }),
  renderModel: (id: string, renders: { png: string; label: string }[]) => call<{ ids: string[] }>(p(`cards/${encodeURIComponent(id)}/render`), { renders }),
  setPoster: (id: string, png: string, time: number) => call<{ image: string }>(p(`cards/${encodeURIComponent(id)}/poster`), { png, time }),
  setVideoRange: (id: string, range: { in?: number | null; out?: number | null }) => call<{ meta: VideoMeta }>(p(`cards/${encodeURIComponent(id)}/video-range`), range),
  extractFrame: (id: string, png: string, time: number) => call<{ id: string }>(p(`cards/${encodeURIComponent(id)}/extract-frame`), { png, time }),
  extractFrames: (id: string, png: string, grid: AnimGrid, from: number, to: number) => call<{ id: string }>(p(`cards/${encodeURIComponent(id)}/extract-frames`), { png, grid, from, to }),
  /** A reply in a chat card, with the cards attached to it (pictures, other chats): the agent answers with the thread so far. */
  retryAnswer: (id: string) => call<{ ok: true }>(p(`cards/${encodeURIComponent(id)}/retry-answer`), {}),
  reply: (id: string, text: string, cards: string[] = [], brief = false) => call<{ ok: true }>(p(`cards/${encodeURIComponent(id)}/reply`), { text, cards, ...(brief ? { brief } : {}) }),
  /** A card a chat message is about, back on the canvas (a deleted one as it was, else a new card from `image`). */
  restoreRef: (chat: string, card: string, image: string) => call<{ id: string }>(p(`cards/${encodeURIComponent(chat)}/restore-ref`), { card, image }),
  /** An empty chat in the free spot nearest the middle of the view. */
  newChat: () => call<{ id: string }>(p('cards/chat'), {}),
  /** A new chat with the thread up to message `at`, beside this one. */
  branchChat: (id: string, at: number) => call<{ id: string }>(p(`cards/${encodeURIComponent(id)}/branch`), { at }),
  /** Paint into an empty card: it becomes an image card with a transparent picture of its size. */
  paintBlank: (id: string) => call<{ stack: string; image: string }>(p(`cards/${encodeURIComponent(id)}/paint-blank`), {}),
  /** A vector card's new version, or a new vector card (no stack: placed at x, y with card size w, h). */
  saveVector: (b: { stack?: string; label?: string; x?: number; y?: number; w?: number; h?: number; png: string; svg: string; doc: unknown }) =>
    call<{ stack: string; image: string }>(p('vector'), b),
  /** A version's paint layers, bottom first (png data URLs only for layers whose pixels changed). */
  savePaint: (b: { stack: string; image: string; layers: { id: string; name: string; opacity: number; blend: string; visible: boolean; png?: string }[] }) =>
    call<{ paint: PaintLayers | null }>(p('paint'), b),
  /** Flatten a version's paint layers into a new version (made active). */
  applyPaint: (stack: string, image: string) => call<{ image: string }>(p('paint/apply'), { stack, image }),
  history: (stack: string) => call<{ images: HistoryImage[] }>(p(`stacks/${encodeURIComponent(stack)}/history`)),
  setActive: (stack: string, image: string) => call<{ ok: true }>(p(`stacks/${encodeURIComponent(stack)}/active`), { image }),
  generate: (req: GenerateRequest) => call<{ ids: string[] }>(p('generate'), req),
  /** Image cards traced into new vector cards (one card: optionally a particular version). */
  vectorize: (req: { stacks: string[]; image?: string; colors: number; detail: 'low' | 'medium' | 'high'; redraw: boolean; quality?: string; model?: string }) =>
    call<{ ids: string[] }>(p('vectorize'), req),
  variations: (req: VariationRequest) => call<{ ids: string[] }>(p('variations'), req),
  edit: (req: EditRequest) => call<{ ok: true }>(p('edit'), req),
  makeSlides: (req: { stacks: string[]; text?: string; variations?: boolean; versions?: boolean; prompts?: boolean }) => call<{ id: string }>(p('slides'), req),
  /** Split character: the card's picture becomes a T-pose body card and a card for each part or weapon. `marks` is the
   *  picture with the artist's marks on it (the marked parts are the ones separated; none: the AI decides). */
  splitCharacter: (req: { stack: string; text?: string; marks?: string; quality?: string; model?: string }) => call<{ queued: number }>(p('characters'), req),
  /** Seamless texture extractor: with `marks`, extracts a 1:1 seamless texture of the marked area; without `marks`,
   *  opens a chat beside the card describing what the AI sees and suggesting seamless textures to extract. */
  extractTexture: (req: { stack: string; text?: string; marks?: string; styles?: string[]; quality?: string; model?: string }) => call<{ queued?: number; chat?: string }>(p('textures'), req),
  slidesOp: (stack: string, op: SlidesOp) => call<{ id: string }>(p('slides/op'), { stack, ...op }),
  upscale: (stack: string, factor = 2) => call<{ ok: true }>(p('upscale'), { stack, factor }),
  crop: (stack: string, box: [number, number, number, number]) => call<{ ok: true }>(p('crop'), { stack, box }),
  cropVersion: (stack: string, image: string, box: [number, number, number, number]) => call<{ ok: true }>(p('crop-version'), { stack, image, box }),
  branch: (stack: string, image: string) => call<{ id: string }>(p('branch'), { stack, image }),
  rerun: (stack: string, image: string) => call<{ ok: true }>(p('rerun'), { stack, image }),
  reprompt: (r: RepromptRequest) => call<{ ok: true }>(p('reprompt'), r),
  runs: () => call<{ runs: RecipeRunView[] }>(p('runs')),
  startRun: (r: { recipe?: string; steps?: Step[]; name?: string; input?: string; selection?: string[]; chat?: string; maxImages?: number }) => call<{ id: number }>(p('runs'), r),
  cancelRun: (id: number) => call<{ ok: true }>(p(`runs/${id}/cancel`), {}),
  resolveRun: (id: number, chosen: string[]) => call<{ ok: true }>(p(`runs/${id}/resolve`), { chosen }),
  /** A run plan for the goal, or (when it asks for words: a review, ideas, a question) `answer`: the chat card the agent
   *  is writing, beside the selection or centred on `at`. */
  planGoal: (goal: string, selection: string[], at?: { x: number; y: number }, chat = false) =>
    call<{ name: string; steps: Step[]; maxImages: number; explanation: string } | { answer: string }>(p('agent/plan'), { goal, selection, at, ...(chat ? { chat } : {}) }),
  makeSheet: (stacks: string[], unify: boolean, quality?: string, text?: string) => call<{ id: string }>(p('sheet'), { stacks, unify, quality, text }),
  /** Layers, bottom first, each with where its picture sits on the board: one new picture with the light and shadows matched. */
  composite: (req: { layers: { stack: string; rect: { x: number; y: number; w: number; h: number } }[]; text?: string; quality?: string; model?: string }) =>
    call<{ id: string }>(p('composite'), req),
  batches: () => call<{ batches: BatchRun[] }>(p('batches')),
  retryBatch: (id: number) => call<{ ok: true }>(p(`batches/${id}/retry`), {}),
  cancelBatch: (id: number) => call<{ cancelled: number }>(p('cancel'), { batch: id }),
  /** Stop the work on one card (an agent edit keeps its latest try). */
  stopStack: (stack: string) => call<{ stopped: number }>(p(`stacks/${encodeURIComponent(stack)}/stop`), {}),
  purgeInfo: () => call<{ images: number; files: number; bytes: number; cards: number }>(p('purge')),
  /** Deleted cards and pictures no card holds, newest first (still on disk until purge). */
  archive: () => call<{ items: ArchiveItem[]; bytes: number }>(p('archive')),
  reinsert: (ids: string[]) => call<{ cards: string[] }>(p('archive/reinsert'), { ids }),
  purge: () => call<{ images: number; files: number; bytes: number; cards: number }>(p('purge'), {}),
  rename: (name: string) => call<{ ok: true }>(p('rename'), { name }),
  /** Store the artist's marks painted onto a card's current image; returns its image id. */
  uploadMarks: (stack: string, dataUrl: string) => call<{ id: string; path: string }>(p('upload'), { stack, data: dataUrl }),
  concept: (name: string, dataUrl: string) => call<{ path: string }>(p('concept'), { name, data: dataUrl }),
  /** text: the artist's instructions for Extract. */
  run: (action: string, extra: { ids?: string[]; boxes?: Box[]; source?: string; text?: string } = {}) =>
    call<{ queued: number }>(p('run'), { action, ...extra }),
  cancel: () => call<{ cancelled: number }>(p('cancel'), {}),
  /** Unity Link (server unity.ts): link a card to a texture in a Unity project (path null unlinks; linking sends it), or
   *  change whether new versions are sent (auto), captures go to the chat (review) and its edits run by themselves for a
   *  number of rounds (rounds; starting sends a fresh capture). */
  unityLink: (stack: string, o: { path?: string | null; auto?: boolean; review?: boolean; rounds?: number; hold?: boolean }) =>
    call<{ link: unknown }>(p(`cards/${encodeURIComponent(stack)}/unity`), o),
  /** Write the card's current version over its Unity texture again; Unity reimports it and sends a capture. */
  unitySend: (stack: string) => call<{ ok: boolean }>(p(`cards/${encodeURIComponent(stack)}/unity/send`), {}),
  make3D: (req: { stacks?: string[]; text?: string; count?: number; views?: boolean }) => call<{ queued: number }>(p('model3d'), req),
  makeViews: (stacks: string[], sides?: ViewSide[], o: { quality?: string; model?: string } = {}) => call<{ queued: number }>(p('views'), { stacks, sides, ...o }),
  clearViews: (stack: string, side?: ViewSide) => call<{ ok: true }>(p('views/clear'), { stack, side }),
}

declare global {
  interface Window {
    /** Present in the desktop app: native file and folder dialogs, a dropped file's path, writing a file, and bringing
     *  the window forward (focus: missing in a window from before it was added). */
    artexDesktop?: {
      dialog: (o: { kind: 'folder' | 'open' | 'save'; title?: string; initial?: string; filter?: string; name?: string }) => Promise<string | null>
      pathForFile: (file: File) => string
      writeFile: (dir: string, name: string, data: ArrayBuffer) => Promise<void>
      focus?: () => Promise<void>
    }
  }
}

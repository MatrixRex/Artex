// Shared between the studio server and the web app.
import type { ModelRef, Role } from './ai.ts'

/** Per-project settings. */
export interface ProjectSettings {
  /** The project brief: what the project is for (a 3D level, game UI, concept art...). The key is from when it was
   *  the level concept. */
  concept_text: string
  style: string
}

/** A note of the project memory: something a chat settled (a decision, a list it made, a rule), kept for later chats. */
export interface MemoryNote {
  id: string
  text: string
  /** The chat it came from ('' for a note written by hand), and that chat's title then. */
  chat: string
  title: string
  created: number
  updated: number
}

/** The project memory (server memory.ts): notes taken from finished chats, which chats read. */
export interface ProjectMemory {
  notes: MemoryNote[]
  /** Chats read it and notes are taken. */
  use: boolean
  /** Chats with messages not read yet, and whether one is being read now. */
  pending: number
  reading: boolean
}

/** Global settings (library). */
export interface GlobalSettings {
  /** The model assigned to each AI job (server ai/registry.ts). */
  roles: Partial<Record<Role, ModelRef>>
  quality: string
  /** Parallel jobs to start with; the queue raises it while calls succeed. */
  parallel: number
  /** Ceiling for the adaptive limit. */
  max_parallel: number
  notify: boolean
}

export type Settings = ProjectSettings & GlobalSettings & { concept_image: string }

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = { concept_text: '', style: '' }

export const DEFAULT_GLOBAL_SETTINGS: GlobalSettings = {
  roles: {},
  quality: 'high',
  parallel: 5,
  max_parallel: 16,
  notify: true,
}

export const PROJECT_SETTING_KEYS = Object.keys(DEFAULT_PROJECT_SETTINGS) as (keyof ProjectSettings)[]
export const GLOBAL_SETTING_KEYS = Object.keys(DEFAULT_GLOBAL_SETTINGS) as (keyof GlobalSettings)[]

export interface Jobs {
  done: number
  total: number
  titles: string[]
  /** Jobs running right now and the current adaptive limit. */
  running: number
  limit: number
}

export interface ProjectSummary {
  id: string
  name: string
  created: number
  /** Last change to the board (ms). */
  edited: number
  /** Board revision: changes the preview's URL when the board changes. */
  rev: number
  /** When the project image was set (0: none, the home grid shows the canvas preview). */
  cover: number
  assets: number
  /** Where the project is on disk. */
  folder: string
  /** In the library's projects/ folder (the default place), not one picked by hand. */
  inLibrary: boolean
  /** Listed, but its folder isn't there any more (moved or deleted outside Artex). */
  missing?: boolean
}

/** Messages the server pushes over /api/ws. */
export type ServerEvent =
  | { type: 'project'; project: string; rev: number }
  | { type: 'jobs'; jobs: Jobs }
  /** Work is done (a batch, a recipe run) or waits for you: a system notification; clicking it shows `cards`. */
  | { type: 'notify'; project: string; title: string; body: string; cards: string[] }
  | { type: 'runs'; project: string }
  | { type: 'build'; id: string }
  /** A project file was double-clicked: the app window opens it. */
  | { type: 'open'; project: string }
  /** The AI connections were changed from outside the window. */
  | { type: 'ai' }

export type Box = [number, number, number, number]

export function parseBox(s: string): Box | null {
  const v = s.split(',').map(Number)
  return v.length === 4 && v.every((n) => Number.isFinite(n)) ? (v as Box) : null
}

export function boxStr(b: Box): string {
  return b.map((v) => v.toFixed(4)).join(',')
}

/** What a driver does for the facade (index.ts). One per Entry.driver. */
import fs from 'node:fs'
import path from 'node:path'
import type { Caps, Entry, McpTool, ModelKind } from '@studio/core'
import type { Usage } from './run.ts'

/** An image for a model: a file path or raw bytes. */
export type ImageInput = string | { data: Buffer; mime?: string }

export type Effort = 'low' | 'medium' | 'high'

export interface AskRequest {
  prompt: string
  images: ImageInput[]
  effort?: Effort
  /** JSON Schema of the answer, for drivers that can enforce one. */
  schema?: object
}

export interface ImageRequest {
  prompt: string
  images: ImageInput[]
  /** Mask for the first image: transparent pixels are the area to edit. */
  mask?: ImageInput
  size?: string
  quality?: string
  transparent?: boolean
  /** Force an opaque background (left out, the model picks one and may cut an isolated subject out on its own). */
  opaque?: boolean
  /** The project context (context.ts pickContext): the art guide the picture follows unless the prompt says otherwise. */
  guide?: string
}

export interface ImageReply {
  png: Buffer
  revisedPrompt?: string
  usage?: Usage
  /** What the model could not do and the studio did for it (fallbacks.ts). */
  approximate?: ('mask' | 'transparent')[]
}

export interface Model3dRequest {
  prompt: string
  images: ImageInput[]
  polycount?: number
  onProgress?: (percent: number) => void
}

export interface Model3dReply {
  glb: Buffer
}

export interface AiDriver {
  ask(entry: Entry, model: string, req: AskRequest): Promise<{ text: string; usage?: Usage }>
  image(entry: Entry, model: string, req: ImageRequest): Promise<ImageReply>
  model3d?(entry: Entry, model: string, req: Model3dRequest): Promise<Model3dReply>
  /** Check the connection and its models without calling one; `spend`: also make small real calls. */
  test(entry: Entry, spend?: boolean): Promise<{ detail: string; available: string[]; caps: Caps; kinds?: ModelKind[]; tools?: McpTool[] }>
}

export const guideText = (guide: string) =>
  'Project art guide: every picture in this project follows it (art style, palette, rendering, shapes, lighting, view ' +
  'and rules). Write the image prompt so the picture follows it; where the request below asks for something else, the ' +
  `request wins. Leave out what the guide says that has nothing to do with this picture.\n"""\n${guide}\n"""`

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

export function imageBytes(img: ImageInput): { data: Buffer; mime: string } {
  if (typeof img === 'string') return { data: fs.readFileSync(img), mime: MIME[path.extname(img).toLowerCase()] || 'image/png' }
  return { data: img.data, mime: img.mime || 'image/png' }
}

export function dataUrl(img: ImageInput): string {
  const b = imageBytes(img)
  return `data:${b.mime};base64,${b.data.toString('base64')}`
}

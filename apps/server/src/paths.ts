import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Library folder: library.db (settings, job queue) and projects/<id>/. */
export const HOME = path.resolve(process.env.ASSET_STUDIO_HOME || path.join(os.homedir(), 'AssetStudio'))
export const PROJECTS_DIR = path.join(HOME, 'projects')
/** MCP servers Artex installed itself (ai/link.ts), one folder each. */
export const TOOLS_DIR = path.join(HOME, 'tools')

export const DEFAULT_PORT = Number(process.env.ASSET_STUDIO_PORT) || 5360

// Both src/main.ts (dev) and dist/server.mjs (built) sit two levels below apps/.
const here = path.dirname(fileURLToPath(import.meta.url))
export const WEB_DIST = path.resolve(here, '../../web/dist')

/** True when `child` is `root` or inside it. */
export function within(root: string, child: string) {
  const r = path.resolve(root).toLowerCase()
  const c = path.resolve(child).toLowerCase()
  return c === r || c.startsWith(r + path.sep)
}

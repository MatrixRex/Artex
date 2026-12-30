/** The mounted board's parts, for the kinds' open views (kinds/types.ts OpenView), which act on the board. */
import type { App } from 'leafer-editor'
import type { LeaferSync } from './sync'
import type { Tools } from './tools'
import type { VectorController } from './vector/session'
import type { PaintController } from './paint/controller'

export interface BoardCtx {
  app: App
  sync: LeaferSync
  tools: Tools
  vector: VectorController
  paint: PaintController
}

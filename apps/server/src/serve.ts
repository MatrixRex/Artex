/** The studio server: HTTP + WebSocket, job queue, recipe runner. Started by main.ts. */
import { serve } from '@hono/node-server'
import './jobs.ts'
import './gen.ts'
import './edit.ts'
import './sheet.ts'
import './slides.ts'
import './model3d.ts'
import { createApp, VERSION, windows } from './http.ts'
import { HOME } from './paths.ts'
import { queue } from './queue.ts'
import { recordUsage } from './library.ts'
import { onUsage } from './ai/run.ts'
import { startUnityLink } from './unity.ts'
import { startRunner } from './recipes.ts'
import { Project } from './project.ts'
import { startMemory } from './memory.ts'

export function startServer(o: { port: number; autoExit: boolean; onReady?: () => void }) {
  onUsage(recordUsage)
  const url = `http://127.0.0.1:${o.port}/`
  const { app, injectWebSocket } = createApp(o.port)
  const server = serve({ fetch: app.fetch, port: o.port, hostname: '127.0.0.1' }, () => {
    console.log(`Artex ${VERSION} on ${url}  (library: ${HOME})`)
    queue.start()
    startUnityLink(o.port)
    startRunner()
    startMemory()
    o.onReady?.()
  })
  injectWebSocket(server)
  // Edits from the last half second reach the project files before the process goes.
  process.on('exit', () => Project.flushAll())
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(0))
  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${o.port} is already in use by another program.` : e)
    process.exit(1)
  })

  if (o.autoExit) {
    // Close when the window has been gone for a while and nothing is running.
    const started = Date.now()
    setInterval(() => {
      if (Date.now() - started < 60_000) return
      if (windows.count() === 0 && windows.idleMs() > 30_000 && queue.idle()) {
        console.log('Window closed and queue empty: exiting')
        process.exit(0)
      }
    }, 5_000).unref()
  }
}

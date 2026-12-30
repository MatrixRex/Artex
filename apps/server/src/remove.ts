/** Delete a project and everything kept about it: its folder, and its rows in library.db (jobs, batches, recipe runs,
 * the outbox an older library still has) with the outbox's PNG copies.
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { lib } from './library.ts'
import { HOME } from './paths.ts'
import { Project } from './project.ts'
import { tx } from './db.ts'

export function deleteProject(id: string) {
  Project.get(id) // 404 for an unknown project
  const running = lib.prepare("SELECT COUNT(*) AS n FROM jobs WHERE project = ? AND status = 'running'").get(id) as { n: number }
  if (running.n) throw new Error('This project has jobs running: cancel its queue and wait for them to finish, then delete it')
  // Libraries from older versions have an outbox table; new ones don't.
  const old = !!lib.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outbox'").get()
  const outbox = old ? (lib.prepare('SELECT * FROM outbox WHERE project = ?').all(id) as { image: string; views?: string }[]) : []
  tx(lib, () => {
    lib.prepare('DELETE FROM jobs WHERE project = ?').run(id)
    lib.prepare('DELETE FROM batches WHERE project = ?').run(id)
    lib.prepare('DELETE FROM runs WHERE project = ?').run(id)
    if (old) lib.prepare('DELETE FROM outbox WHERE project = ?').run(id)
  })
  // sharp keeps recently read files open, which stops Windows from deleting them.
  sharp.cache(false)
  sharp.cache(true)
  Project.removeFolder(id)
  const outboxDir = path.join(HOME, 'outbox')
  const files = new Set<string>()
  for (const r of outbox) {
    files.add(r.image)
    try {
      for (const f of Object.values(JSON.parse(r.views ?? '{}') as Record<string, string>)) files.add(f)
    } catch {
      /* no views */
    }
  }
  for (const f of files) if (f && path.dirname(path.resolve(f)) === path.resolve(outboxDir)) fs.rmSync(f, { force: true })
}
